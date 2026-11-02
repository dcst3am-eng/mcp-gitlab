/** Trusted host configuration; validate before loading or attaching any credential. */
export interface DestinationOptions {
  baseUrl?: string;
  allowedOrigin?: string;
  allowInsecureHttp?: boolean;
}

function hasUnsafeCharacters(value: string): boolean {
  return [...value].some(
    (character) =>
      character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127 || character === '\\',
  );
}
function parse(value: string | undefined): URL {
  if (!value || hasUnsafeCharacters(value) || !/^https?:\/\//.test(value))
    throw new Error('Explicit valid GitLab destination configuration is required');
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash)
    throw new Error('GitLab destination must not contain credentials, query or fragment');
  return url;
}

export class GitLabDestination {
  readonly baseUrl: string;
  private readonly origin: string;
  private readonly prefix: string;

  constructor(options: DestinationOptions) {
    const base = parse(options.baseUrl ?? process.env.GITLAB_BASE_URL);
    const allowed = parse(options.allowedOrigin ?? process.env.GITLAB_ALLOWED_ORIGIN);
    if (allowed.pathname !== '/' || base.origin !== allowed.origin)
      throw new Error('GitLab API origin differs from the independently pinned allowed origin');
    const allowHttp =
      options.allowInsecureHttp ?? process.env.GITLAB_ALLOW_INSECURE_HTTP === 'true';
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && allowHttp === true))
      throw new Error('GitLab HTTP transport requires explicit trusted opt-in');
    this.prefix = base.pathname.replace(/\/$/, '');
    if (!this.prefix.endsWith('/api/v4')) throw new Error('GitLab API base must end with /api/v4');
    this.origin = allowed.origin;
    this.baseUrl = base.origin + this.prefix;
  }

  resolve(path: string): URL {
    if (!path || hasUnsafeCharacters(path) || path.startsWith('//'))
      throw new Error('GitLab request destination is not permitted');
    // A leading slash historically meant an API-relative path. Retain it, but
    // validate the resolved result so traversal cannot escape the API prefix.
    const url = new URL(path.replace(/^\/(?!\/)/, ''), this.baseUrl + '/');
    if (
      url.origin !== this.origin ||
      url.username ||
      url.password ||
      url.hash ||
      (url.pathname !== this.prefix && !url.pathname.startsWith(this.prefix + '/'))
    )
      throw new Error('GitLab request destination is not permitted');
    return url;
  }
}
