# GitLab MCP Server — Code Review Agent

MCP server for automated GitLab Merge Request code review, built with TypeScript, running in Docker.

## Stack

- **Runtime**: Node.js 22, TypeScript 5.x (strict mode)
- **MCP SDK**: `@modelcontextprotocol/sdk` (McpServer, StreamableHTTP & Stdio transports)
- **GitLab API**: Native fetch with typed responses, 30 s timeout per request
- **Testing**: Vitest + `@vitest/coverage-v8`
- **Container**: Docker (node:22-alpine, non-root user)
- **CI/CD**: GitLab CI/CD

## Project Structure

```
src/
  server.ts          # MCP server entry point (HTTP or Stdio)
  tools/             # MCP tools — one file per tool
    list_open_mrs.ts
    get_mr_details.ts
    get_mr_diff.ts
    get_source_file.ts
    post_review_comment.ts
    get_mr_notes.ts
    approve_mr.ts
    search_mrs.ts
    get_mrs_by_issue.ts
  gitlab/
    client.ts        # GitLab API client (rate limiting, pagination, retry, timeout)
    types.ts         # Typed GitLab API responses
  utils/
    errors.ts        # Result<T,E>, McpToolResult and structured MCP error responses
    logger.ts        # Structured JSON logging (pino)
    response.ts      # truncateForLlm() — LLM context-window guard (200k chars)
docs/
  tools.md           # MCP tool schemas and usage
  perplexity.md      # Perplexity integration guide
```

## Development Environment

> **All development commands (install, test, lint, format, typecheck, build) MUST be executed
> inside the Docker container, not on the host machine.**
>
> This guarantees every contributor and every CI job runs the same Node.js version, the same
> native binaries, and the same OS-level dependencies. Running commands on the host is
> explicitly prohibited — results may differ and will not reflect what runs in production.

The `gitlab-mcp-bash` service (defined in `docker-compose.yml`) is the canonical dev shell.
It targets the `builder` stage of `Dockerfile`, mounts the repo as a volume so edits are
reflected instantly, and persists `node_modules` in a named Docker volume to avoid reinstalls
on every start.

### Start the dev shell

```bash
# Open an interactive shell inside the container (all subsequent commands run here)
docker compose --profile dev run --rm gitlab-mcp-bash
```

All commands below must be executed **inside that shell** (or prefixed with
`docker compose --profile dev run --rm gitlab-mcp-bash` for one-off execution).

### Rebuild the dev image (after changing package.json or Dockerfile)

```bash
docker compose --profile dev build gitlab-mcp-bash
```

## Commands

> Run these commands **inside the container** (see [Development Environment](#development-environment) above).

```bash
# Install / sync dependencies
npm install

# Dev server (hot reload via tsx watch)
npm run dev

# Test
npm test

# Test with coverage
npm run test:coverage

# Type check
npm run typecheck

# Lint (strict — 0 warnings allowed)
npm run lint

# Lint with auto-fix
npm run lint:fix

# Format all files with Prettier
npm run format

# Check formatting without writing
npm run format:check

# Build TypeScript → dist/
npm run build
```

### Docker (production image)

```bash
# Build production image (run on host)
docker build -t gitlab-mr-review-mcp .

# Run production image (run on host)
docker run --rm -p 3000:3000 gitlab-mr-review-mcp

# Start via Compose (run on host)
docker compose up
```

## TypeScript Conventions

- `strict: true`, `noUncheckedIndexedAccess: true`
- No `any` — use `unknown` with narrowing or explicit generic types; `vi.mocked()` in tests
- Zod schemas for all MCP tool input schemas with `.describe()`
- GitLab API responses typed in `src/gitlab/types.ts`
- `McpToolResult` = narrow `{ content: Array<{type:'text';text:string}>, isError?, [k:string]:unknown }` — satisfies SDK's `CallToolResult` structurally
- ES modules (`"type": "module"` in package.json)

## MCP Tool Design Rules

- Each tool in a separate file in `src/tools/`
- **Security**: Per-request McpServer instantiation for HTTP mode (CVE-2026-25536 mitigation)
- **Shared GitLabClient** across requests in HTTP mode (token cached in memory, rate bucket shared)
- Mutating tools (`approve_mr`, `post_review_comment`) require explicit `confirm: true` parameter
- All tools return `{ content: [...], isError?: boolean }` via Result mapping
- Tool responses truncated to 200 000 chars via `truncateForLlm()` to protect LLM context window

## GitLab API Rules

- Rate limit: 600 req/min implemented via token bucket in `GitLabClient`
- **Timeout**: 30 s `AbortController` on every `fetch` call (both `request()` and `fetchAll()`)
- `fetchAll()` wrapped in `try/catch` — network errors return `failure(GITLAB_NETWORK_ERROR)` instead of throwing
- New error codes: `GITLAB_TIMEOUT_ERROR`, `GITLAB_NETWORK_ERROR` (in addition to `GITLAB_AUTH_ERROR`, `GITLAB_API_ERROR`)
- Pagination supported via `fetchAll<T>` helper (use `fetchAll<GitLabMR>`, not `fetchAll<GitLabMR[]>`)
- Token resolution priority: Docker Secret (`/run/secrets/gitlab_token`) → local `.secrets/gitlab_token` → `GITLAB_TOKEN` env var
- Use `GITLAB_TOKEN` env var for Perplexity, PHPStorm, and CI/CD — keeps the image credential-free
- Automatic fallback for large diffs: Raw diff → `/diffs` → `/changes`
- Raw diff validation uses `/^diff --git /m` regex (not fragile `includes()`)

## Security

- `MCP_AUTH_TOKEN` absence in `NODE_ENV=production` causes `process.exit(1)` at startup
- Content-Type validation (`application/json`) before `JSON.parse` in HTTP mode
- JSON parse errors return `400 Bad Request` instead of `500`
- Global `unhandledRejection` / `uncaughtException` handlers terminate the process and log to stderr

## Graceful Shutdown (HTTP mode)

- `SIGTERM` / `SIGINT` → `server.close()` → drain connections → `process.exit(0)`
- Force exit after 10 s if connections don't drain

## Logging

- Structured JSON (pino) sent to `stderr` in Stdio mode
- `correlationId` tracking for all requests
- Never log secrets or full diff content
- Timeout and network errors reported with `GITLAB_TIMEOUT_ERROR` / `GITLAB_NETWORK_ERROR` codes

## Testing

- Unit tests for each tool in `src/tools/__tests__/`
- GitLabClient tests in `src/gitlab/__tests__/client.test.ts`
- **No `any` in tests** — all mocks typed via `vi.mocked()`; `mockClient: GitLabClient` (not `any`)
- Tests for success, 4xx/5xx errors, fallback logic, timeout errors, and network errors
- `content[0]!` non-null assertion used in tests (satisfies `noUncheckedIndexedAccess`)

## Skills

This project follows patterns from:

- `typescript-advanced-types`: Result types, Zod schemas
- `nodejs-backend-patterns`: Stdio/HTTP transports, stream handling, graceful shutdown
- `error-handling-patterns`: Multi-level fallbacks for API, timeout & network error codes
- `javascript-testing-patterns`: Vitest mocking with `vi.mocked()`
- `api-integration-patterns`: Pagination and retry logic

## User-facing Documentation

> All user-facing documentation is written in **Russian**. Agent instruction files (AGENTS.md, skills/) are in **English**.

| File                     | Language | Description                                              |
| ------------------------ | -------- | -------------------------------------------------------- |
| `docs/tools.md`          | Russian  | Tool reference: parameters, return values, curl examples |
| `docs/perplexity.md`     | Russian  | AI client integration: Perplexity, Claude, Cursor, VS Code, JetBrains |
| `docs/deployment.md`     | Russian  | Deployment: Docker Compose, Swarm, Node.js, secret rotation |
| `docs/development.md`    | Russian  | Developer guide: dev-shell, OCP tool addition, TypeScript conventions |
| `docs/debugging.md`      | Russian  | Debugging: log format, error codes, 8+ common issues with diagnostics |
| `README.md`              | Russian  | Project overview: quickstart, architecture diagram, env vars |
| `CHANGELOG.md`           | Russian  | Release history (Keep a Changelog format)                |

## Documentation Language Rule

| File type                                    | Language    | Examples                              |
| -------------------------------------------- | ----------- | ------------------------------------- |
| AI agent instructions and model context      | **English** | `AGENTS.md`, `.github/skills/**`, `.agents/skills/**` |
| All other project documentation              | **Russian** | `README.md`, `CHANGELOG.md`, `docs/**` |

> **Rationale**: Agent instructions (AGENTS.md, skills) are read directly by LLMs —
> English yields more predictable instruction-following. User documentation is written
> in the language of the audience — the team's operators and developers.

