# Changelog

Все значимые изменения этого проекта задокументированы в этом файле.

Формат следует [Keep a Changelog](https://keepachangelog.com/ru/1.0.0/),  
версионирование следует [Semantic Versioning](https://semver.org/lang/ru/).

---

## [Unreleased]

### Added

- `create_mr_draft_comment` — сохранение общего или привязанного к строке чернового комментария без публикации ревью.

### Fixed

- При отключённых повторах GitLab API клиент больше не повторяет запрос после ответа `429`.

---

## [1.0.0] — 2026-05-28

### Added

#### Инструменты (MCP Tools)

- **`list_open_mrs`** — список Merge Requests с фильтрацией по статусу (`opened`, `closed`, `merged`, `all`)
- **`get_mr_details`** — полная информация о конкретном MR: заголовок, описание, авторы, статус, ветки
- **`get_mr_diff`** — unified diff изменений с 3-уровневым fallback: Raw diff → `/diffs` API → `/changes` legacy API; валидация через regex `/^diff --git /m`
- **`get_source_file`** — содержимое файла из репозитория по ветке/тегу/SHA; ограничение в 5 MB
- **`post_review_comment`** — публикация комментария к MR (мутирующий, требует `confirm: true`)
- **`get_mr_notes`** — комментарии и дискуссии MR с опцией включения системных заметок
- **`approve_mr`** — одобрение MR (мутирующий, требует `confirm: true`)
- **`search_mrs`** — поиск MR по тексту, автору, исполнителю, меткам и исходной ветке
- **`get_mrs_by_issue`** — MR, явно связанные с GitLab Issue через API (требует GitLab Premium)

#### Транспорты

- **HTTP-режим** (порт 3000) — stateless, per-request `McpServer` со shared `GitLabClient`
- **Stdio-режим** (`--stdio`) — для Claude Desktop, Perplexity, Cursor, VS Code GitHub Copilot, JetBrains AI

#### GitLab API Client (`GitLabClient`)

- Token Bucket rate limiter: 600 req/min
- `AbortController` таймаут 30 секунд на каждый `fetch` (HTTP и pagination)
- `fetchAll<T>` helper — постраничная загрузка через `X-Next-Page` header
- Приоритет секретов: Docker Secret → `.secrets/gitlab_token` → `GITLAB_TOKEN` env var
- Типизированные ответы через `src/gitlab/types.ts`

#### Утилиты

- **`Result<T, E>`** — тип-безопасный паттерн для обработки ошибок без исключений
- **`truncateForLlm()`** — ограничение ответов до 200 000 символов для защиты контекстного окна LLM
- **`pino` logger** с AsyncLocalStorage для `correlationId` трейсинга
- `toMcpError()` — конвертация `AppError` в структурированный MCP-ответ

#### Инфраструктура

- Docker multi-stage build: stage `builder` (dev) + stage `runner` (production)
- Non-root user `mcp:1001` в production-образе
- `docker-compose.yml` с production-сервисом и dev-shell (`--profile dev`)
- `Dockerfile.bundle` — альтернативный bundled вариант образа
- Dev-shell через `gitlab-mcp-bash` сервис: hot-reload via `tsx watch`, named volume для `node_modules`

#### Разработка и качество

- ESLint 9 Flat Config + `typescript-eslint` strict, 0 warnings policy
- Prettier с конфигом: `printWidth: 100`, `singleQuote: true`, `trailingComma: all`
- TypeScript: `strict: true`, `noUncheckedIndexedAccess: true`, `noUnusedLocals: true`
- Vitest + `@vitest/coverage-v8`: 35+ тестов, полное покрытие всех инструментов и клиента
- Тесты для: success, API errors (4xx/5xx), fallback логика, timeout errors, network errors

#### Документация

- `docs/tools.md` — справочник инструментов с параметрами и примерами HTTP-вызовов
- `docs/perplexity.md` — интеграция с Perplexity, Claude Desktop, Cursor, VS Code GitHub Copilot, JetBrains AI, PHPStorm
- `docs/deployment.md` — три сценария деплоя, graceful shutdown diagram, ротация секретов
- `docs/development.md` — dev-shell guide, OCP-гайд добавления инструментов, TypeScript-конвенции
- `docs/debugging.md` — анатомия логов, коды ошибок, 8 типичных проблем с диагностикой
- `AGENTS.md` — source of truth для AI-агентов на английском языке

### Security

- **CVE-2026-25536 mitigation**: per-request `McpServer` instantiation в HTTP-режиме — каждый запрос получает изолированный экземпляр сервера
- **`MCP_AUTH_TOKEN` enforcement**: при `NODE_ENV=production` и отсутствии токена — `process.exit(1)`, отказ от запуска
- **Non-root container**: production-образ запускается от пользователя `mcp:1001` (не `root`)
- **Content-Type validation**: проверка `application/json` перед `JSON.parse()` — защита от некорректных запросов
- **400 Bad Request**: ошибки `JSON.parse()` возвращают `400`, не `500` — не утекает информация об ошибках сервера
- **Secrets redaction**: никакие секреты и полный diff не попадают в логи
- **Global error handlers**: `unhandledRejection` / `uncaughtException` → `log.error()` → `process.exit(1)` — предотвращение silent failures
- **Graceful shutdown**: `SIGTERM`/`SIGINT` → `server.close()` → drain → выход за 10 секунд с принудительным завершением

[Unreleased]: https://gitlab.com/compare/v1.0.0...HEAD
[1.0.0]: https://gitlab.com/releases/tag/v1.0.0

## Unreleased — UER GitLab Operations

- Добавлены read-only `get_mr_approval_context` и opt-in `mr_approver` profile с `approve_mr_revision_checked`: SHA binding, synchronization/actor/rules checks, read-after-write и идемпотентность.
- Discussion writes дополнены digest-binding и повторным чтением notes непосредственно перед записью.
- CE API gaps обрабатываются fail-closed; legacy Approve не является fallback. Live write E2E новой реализации не выполнялся.

## Unreleased — credential origin boundary

- GitLabClient больше не выбирает fallback host; все HTTP методы требуют explicit API URL и независимый allowed origin до чтения credentials.
- Redirect запрещены независимо от caller options; HTTP требует явного opt-in. Compose и примеры обновлены для fail-closed миграции.
- Удалены response/error body и raw-diff sample из диагностических logs; добавлены synthetic origin/scheme/port/redirect/echo regression tests.
