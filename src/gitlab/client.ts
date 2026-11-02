import { GitLabDestination, type DestinationOptions } from './destination.js';
import fs from 'node:fs';
import { log } from '../utils/logger.js';
import { type Result, failure, success, createError, type AppError } from '../utils/errors.js';

/** Maximum time (ms) to wait for a single GitLab API response before aborting. */
const FETCH_TIMEOUT_MS = 30_000;

class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly capacity: number;
  private readonly fillRate: number; // tokens per ms

  constructor(capacity: number, fillRatePerMin: number) {
    this.capacity = capacity;
    this.tokens = capacity;
    this.lastRefill = Date.now();
    this.fillRate = fillRatePerMin / 60000;
  }

  async waitForToken(): Promise<void> {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }
    const waitTime = (1 - this.tokens) / this.fillRate;
    // Cap wait time to avoid hanging too long
    const actualWait = Math.min(waitTime, 10000);
    await new Promise((resolve) => setTimeout(resolve, actualWait));
    return this.waitForToken();
  }

  private refill() {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.fillRate);
    this.lastRefill = now;
  }
}

export interface GitLabClientOptions extends DestinationOptions {
  token?: string;
  tokenPath?: string;
}

export class GitLabClient {
  private readonly destination: GitLabDestination;
  private token: string | null = null;
  private readonly tokenPath: string;
  private readonly bucket: TokenBucket;

  constructor(options: GitLabClientOptions = {}) {
    this.destination = new GitLabDestination(options);
    log.info('GitLab client destination validated');
    this.tokenPath = options.tokenPath || '/run/secrets/gitlab_token';
    this.token = options.token || null;
    this.bucket = new TokenBucket(10, 600); // Capacity 10, 600 req/min
  }

  private ensureToken(): string {
    if (this.token) return this.token;

    // Priority 1: Docker Secrets (production / Docker Swarm)
    try {
      if (fs.existsSync(this.tokenPath)) {
        log.debug('Reading configured GitLab token secret');
        this.token = fs.readFileSync(this.tokenPath, 'utf8').trim();
        return this.token;
      }
    } catch {
      log.error('Configured GitLab token secret unavailable');
    }

    // Priority 2: Local .secrets/ directory (developer workstation)
    const localSecret = './.secrets/gitlab_token';
    if (fs.existsSync(localSecret)) {
      log.debug('Reading local GitLab token secret');
      this.token = fs.readFileSync(localSecret, 'utf8').trim();
      return this.token;
    }

    // Priority 3: Environment variable — preferred for Perplexity, PHPStorm, CI/CD
    // Each user passes their own token via -e GITLAB_TOKEN=... without baking it into the image
    if (process.env['GITLAB_TOKEN']) {
      log.info('Reading GitLab token from GITLAB_TOKEN environment variable');
      this.token = process.env['GITLAB_TOKEN'];
      return this.token;
    }

    log.error('GitLab token source is unavailable');
    throw new Error('GitLab token not found');
  }

  async request<T>(
    path: string,
    options: RequestInit = {},
    retries = 3,
    rawResponse = false,
    silentError = false,
  ): Promise<Result<T, AppError>> {
    let url: URL;
    try {
      url = this.destination.resolve(path);
    } catch {
      return failure(
        createError('GITLAB_DESTINATION_DENIED', 'GitLab request destination is not permitted'),
      );
    }

    await this.bucket.waitForToken();

    const token = this.ensureToken();
    const headers = new Headers(options.headers);
    headers.set('Private-Token', token);

    if (rawResponse) {
      headers.set('Accept', 'text/plain');
    } else if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        if (rawResponse) {
          const text = await response.text();
          log.debug(`Raw response length: ${text.length}`);
          return success(text as unknown as T);
        }
        const data = await response.json();
        return success(data as T);
      }

      if (response.status === 401 || response.status === 403) {
        if (!silentError) {
          log.error(`GitLab authentication or authorization failed: ${response.status}`);
        }
        return failure(
          createError(
            'GITLAB_AUTH_ERROR',
            `GitLab authentication or authorization failed: ${response.status}`,
            {
              status: response.status,
            },
          ),
        );
      }

      if ((response.status === 429 || response.status >= 500) && retries > 0) {
        const backoff = Math.pow(2, 4 - retries) * 1000;
        if (!silentError) {
          log.warn(`Retrying GitLab request after status ${response.status}`);
        }
        await new Promise((resolve) => setTimeout(resolve, backoff));
        return this.request(path, options, retries - 1, rawResponse, silentError);
      }

      if (!silentError) log.error('GitLab API request failed', { status: response.status });
      return failure(
        createError('GITLAB_API_ERROR', `GitLab API request failed: ${response.status}`, {
          status: response.status,
        }),
      );
    } catch (error) {
      clearTimeout(timeoutId);

      const isTimeout = error instanceof Error && error.name === 'AbortError';

      if (!isTimeout && retries > 0) {
        const backoff = Math.pow(2, 4 - retries) * 1000;
        if (!silentError) log.warn('Retrying GitLab request after network failure');
        await new Promise((resolve) => setTimeout(resolve, backoff));
        return this.request(path, options, retries - 1, rawResponse, silentError);
      }

      const message = isTimeout
        ? `Request timed out after ${FETCH_TIMEOUT_MS}ms`
        : 'GitLab network request failed';
      const code = isTimeout ? 'GITLAB_TIMEOUT_ERROR' : 'GITLAB_NETWORK_ERROR';

      if (!silentError) {
        log.error(`GitLab ${isTimeout ? 'timeout' : 'network error'}`, {
          error: message,
        });
      }
      return failure(createError(code, message));
    }
  }

  async fetchAll<T>(
    path: string,
    options: RequestInit = {},
    silentError = false,
  ): Promise<Result<T[], AppError>> {
    let allData: T[] = [];
    let currentPath = path.includes('?') ? `${path}&per_page=100` : `${path}?per_page=100`;

    while (true) {
      let url: URL;
      try {
        url = this.destination.resolve(currentPath);
      } catch {
        return failure(
          createError('GITLAB_DESTINATION_DENIED', 'GitLab request destination is not permitted'),
        );
      }
      await this.bucket.waitForToken();
      const token = this.ensureToken();
      const headers = new Headers(options.headers);
      headers.set('Private-Token', token);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

      try {
        const response = await fetch(url, {
          ...options,
          headers,
          signal: controller.signal,
          redirect: 'error',
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
          if (!silentError) log.error('GitLab page request failed', { status: response.status });
          return failure(
            createError('GITLAB_API_ERROR', `Failed to fetch page: ${response.status}`, {
              status: response.status,
            }),
          );
        }

        const data: unknown = await response.json();
        if (Array.isArray(data)) {
          allData = allData.concat(data as T[]);
        } else {
          return failure(
            createError(
              'GITLAB_API_ERROR',
              'Expected an array from a paginated GitLab API response',
            ),
          );
        }

        const nextPage = response.headers.get('X-Next-Page');
        if (!nextPage || nextPage === '') {
          break;
        }

        const urlObj = new URL(url);
        urlObj.searchParams.set('page', nextPage);
        currentPath = urlObj.toString();
      } catch (error) {
        clearTimeout(timeoutId);

        const isTimeout = error instanceof Error && error.name === 'AbortError';
        const message = isTimeout
          ? `Request timed out after ${FETCH_TIMEOUT_MS}ms`
          : 'GitLab network request failed';
        const code = isTimeout ? 'GITLAB_TIMEOUT_ERROR' : 'GITLAB_NETWORK_ERROR';

        if (!silentError) {
          log.error(`GitLab paginated ${isTimeout ? 'timeout' : 'network error'}`, {
            error: message,
          });
        }
        return failure(createError(code, message));
      }
    }

    return success(allData);
  }

  /** One untruncated GitLab API page. Missing pagination evidence fails closed. */
  async fetchPage<T>(
    path: string,
    page: number,
    perPage: number,
  ): Promise<
    Result<
      {
        items: T[];
        nextPage: number | null;
        complete: boolean;
      },
      AppError
    >
  > {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(perPage) ||
      perPage < 1 ||
      perPage > 100
    ) {
      return failure(createError('GITLAB_API_ERROR', 'Invalid pagination parameters'));
    }
    let url: URL;
    try {
      url = this.destination.resolve(path);
    } catch {
      return failure(
        createError('GITLAB_DESTINATION_DENIED', 'GitLab request destination is not permitted'),
      );
    }
    url.searchParams.set('page', String(page));
    url.searchParams.set('per_page', String(perPage));
    await this.bucket.waitForToken();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        headers: { 'Private-Token': this.ensureToken() },
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) {
        return failure(
          createError('GITLAB_API_ERROR', `GitLab notes page failed: ${response.status}`, {
            status: response.status,
          }),
        );
      }
      const items: unknown = await response.json();
      if (!Array.isArray(items)) {
        return failure(createError('GITLAB_API_ERROR', 'GitLab notes page is not an array'));
      }
      const reportedPage = response.headers.get('X-Page');
      if (reportedPage !== null && Number(reportedPage) !== page) {
        return failure(createError('GITLAB_API_ERROR', 'GitLab returned a different page'));
      }
      const next = response.headers.get('X-Next-Page');
      const totalPages = response.headers.get('X-Total-Pages');
      if (next === null && totalPages === null) {
        return failure(createError('GITLAB_API_ERROR', 'GitLab omitted pagination headers'));
      }
      if (next && (!/^\d+$/.test(next) || Number(next) !== page + 1)) {
        return failure(createError('GITLAB_API_ERROR', 'Invalid next page header'));
      }
      if (
        !next &&
        totalPages !== null &&
        (!/^\d+$/.test(totalPages) || Number(totalPages) > page)
      ) {
        return failure(createError('GITLAB_API_ERROR', 'Contradictory total pages header'));
      }
      return success({
        items: items as T[],
        nextPage: next ? Number(next) : null,
        complete: !next,
      });
    } catch {
      return failure(createError('GITLAB_NETWORK_ERROR', 'GitLab page network request failed'));
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
