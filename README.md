# GitLab Merge Request Code Review MCP Server

![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js)
![Docker](https://img.shields.io/badge/Docker-multi--stage-2496ED?logo=docker)
![Vitest](https://img.shields.io/badge/Tested%20with-Vitest-6E9F18?logo=vitest)
![License](https://img.shields.io/badge/License-MIT-yellow)

MCP-сервер для автоматизированного code review Merge Requests в GitLab — работает с Claude, Perplexity, Cursor, VS Code и JetBrains AI.

---

## Быстрый старт

```bash
# 1. Подготовьте секреты
mkdir -p .secrets
echo "glpat-xxxxxxxxxxxxxxxxxxxx" > .secrets/gitlab_token
openssl rand -hex 24                > .secrets/mcp_auth_token

# 2. Настройте URL (для корпоративного GitLab)
echo "GITLAB_BASE_URL=https://gitlab.yourcompany.com/api/v4" > .env
echo "GITLAB_ALLOWED_ORIGIN=https://gitlab.yourcompany.com" >> .env

# 3. Запустите
docker compose up -d
```

Health check: `GET http://localhost:3000/health` (без авторизации).

---

## Инструменты

| Инструмент              | Описание                                                   | Тип              |
| ----------------------- | ---------------------------------------------------------- | ---------------- |
| `list_open_mrs`         | Список MR с фильтрацией по статусу                         | Чтение           |
| `get_mr_details`        | Полная информация о MR: заголовок, описание, статус, ветки | Чтение           |
| `get_mr_diff`           | Unified diff изменений (3-уровневый fallback)              | Чтение           |
| `get_source_file`       | Содержимое файла из репозитория по ветке/SHA               | Чтение           |
| `get_mr_notes`          | Комментарии и дискуссии MR                                 | Чтение           |
| `search_mrs`            | Поиск MR по тексту, автору, меткам, ветке                  | Чтение           |
| `get_mrs_by_issue`      | MR, связанные с конкретным GitLab Issue                    | Чтение           |
| `post_review_comment`   | Публикация комментария к MR                                | **Мутирующий** ⚠️ |
| `create_mr_draft_comment` | Сохранение неопубликованного комментария к MR              | **Мутирующий** ⚠️ |
| `approve_mr`            | Одобрение (Approve) MR                                     | **Мутирующий** ⚠️ |

> ⚠️ Мутирующие инструменты требуют явного параметра `confirm: true`.

### UER: профили и контролируемый lifecycle

По умолчанию `MCP_CAPABILITY_PROFILE=reviewer`: доступны только чтение MR, полного/постраничного Review Context, версий diff, исходников, notes и discussions, а также проверка write identity. Таблица выше включает legacy-инструменты; `post_review_comment`, `create_mr_draft_comment` и `approve_mr` доступны только в профиле `legacy`.

UER использует отдельные opt-in подключения родительского workflow:

| Профиль | Дополнительная операция | Обязательный флаг |
| --- | --- | --- |
| `state_writer` | `create_mr_internal_note` | `GITLAB_INTERNAL_NOTE_WRITE_ENABLED=true` |
| `review_publisher` | `create_mr_inline_discussion` | `GITLAB_INLINE_DISCUSSION_WRITE_ENABLED=true` |
| `discussion_writer` | `create_mr_discussion_reply`, `resolve_mr_discussion` | `GITLAB_DISCUSSION_WRITE_ENABLED=true` |

Независимый reviewer остаётся read-only. Подписанную Hybrid Policy и полномочия на запись проверяет родительский UER workflow; capability profile сам по себе не разрешает публикацию. Контролируемые операции сохраняют проверки ревизий, авторизации, дублей и read-after-write. При неизвестном результате нужна сверка перед повтором.

На тестовом MR `388!6249` подтверждены публикация, сохранение и восстановление четырёх State snapshots, технический ответ и resolve после независимого повторного ревью. Это не подтверждение автоматической публикации на других MR. `get_mr_approval_context` и `approve_mr_revision_checked` отсутствуют: автоматический approve через Hybrid workflow недоступен. Merge и принятие подтверждённого риска требуют отдельного решения человека. Закрытие MR этим MCP не поддерживается; тестовый MR закрывается через GitLab UI без merge и удаления ветки.

---

## Архитектура

```
                    ┌─────────────────────────────────────────┐
                    │         GitLab MCP Server               │
                    │                                         │
  AI Client         │   HTTP mode (port 3000)                 │
  ─────────         │   ┌─────────────────────────┐           │
  Claude / ─────────┼──►│  POST /                 │           │
  Perplexity        │   │  Auth: Bearer token     │           │
  Cursor            │   │  Per-request McpServer  │           │
  VS Code     OR    │   └───────────┬─────────────┘           │
  JetBrains         │               │                         │
                    │   Stdio mode (--stdio)                   │
                    │   ┌─────────────────────────┐           │
                    │   │  stdin/stdout           │           │
                    │   │  Single McpServer       │           │
                    │   └───────────┬─────────────┘           │
                    │               │                         │
                    │   ┌───────────▼─────────────┐           │
                    │   │   registerTools()       │           │
                    │   │   10 MCP Tools          │           │
                    │   └───────────┬─────────────┘           │
                    │               │                         │
                    │   ┌───────────▼─────────────┐           │
                    │   │   GitLabClient          │           │
                    │   │   Rate limit 600/min    │           │
                    │   │   Timeout 30s           │           │
                    │   │   fetchAll pagination   │           │
                    └───┴───────────┬─────────────┴───────────┘
                                    │
                                    ▼
                         GitLab API (REST)
                         /api/v4/projects/...
```

---

## Настройка секретов

Сервер использует два вида секретов, которые **никогда не должны попадать в Git**:

### GitLab Token (`gitlab_token`)

Personal Access Token вашего аккаунта GitLab.

- **Где взять:** User Settings → Access Tokens
- **Необходимые права:** `api`, `read_repository`
- **Роль в проектах:** Developer или выше

### MCP Auth Token (`mcp_auth_token`)

Защита HTTP-эндпоинта сервера.

- **Как сгенерировать:** `openssl rand -hex 24`
- **Использование:** заголовок `Authorization: Bearer <token>`
- ⚠️ В `NODE_ENV=production` без токена сервер **откажется стартовать**.

---

## Переменные окружения

| Переменная         | Обязательна | По умолчанию                          | Описание                              |
| ------------------ | ----------- | ------------------------------------- | ------------------------------------- |
| `GITLAB_BASE_URL` | Да | отсутствует | Явный GitLab API URL |
| `GITLAB_ALLOWED_ORIGIN` | Да | отсутствует | Независимый доверенный origin: схема, host, port |
| `GITLAB_ALLOW_INSECURE_HTTP` | Нет | `false` | Явное разрешение HTTP для точно закреплённого origin |
| `GITLAB_TOKEN`     | —           | —                                     | GitLab PAT (если нет `.secrets/` файла) |
| `MCP_AUTH_TOKEN`   | prod        | `dev-token` (только dev!)             | Bearer-токен для HTTP-эндпоинта       |
| `LOG_LEVEL`        | —           | `info`                                | Уровень логирования: `debug`/`info`/`warn`/`error` |
| `PORT`             | —           | `3000`                                | HTTP-порт сервера                     |
| `NODE_ENV`         | —           | —                                     | Установите `production` для prod-окружения  |

### Приоритет токенов

```
┌─────────────────┬──────────────────────────────────────┬──────────────────────────┐
│ Приоритет       │ Источник                             │ Рекомендуется для        │
├─────────────────┼──────────────────────────────────────┼──────────────────────────┤
│ 1 (высший)      │ Docker Secret                        │ Docker Swarm/production  │
│                 │ /run/secrets/gitlab_token            │                          │
├─────────────────┼──────────────────────────────────────┼──────────────────────────┤
│ 2               │ Локальный файл                       │ Локальная разработка     │
│                 │ ./.secrets/gitlab_token              │                          │
├─────────────────┼──────────────────────────────────────┼──────────────────────────┤
│ 3 (низший)      │ Переменная окружения GITLAB_TOKEN    │ CI/CD, Perplexity,       │
│                 │                                      │ Cursor, VS Code          │
└─────────────────┴──────────────────────────────────────┴──────────────────────────┘
```

---

## Интеграция с AI-клиентами

Подробные конфиги для каждого клиента — в [docs/perplexity.md](docs/perplexity.md):

```json
{
  "command": "docker",
  "args": [
    "run", "-i", "--rm", "--network", "host",
    "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
    "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
    "gitlab-mr-review-mcp",
    "node", "dist/server.js", "--stdio"
  ]
}
```

---

## Безопасность

| Мера                             | Описание                                                                  |
| -------------------------------- | ------------------------------------------------------------------------- |
| CVE-2026-25536 mitigation        | Per-request `McpServer` в HTTP-режиме — изоляция между запросами          |
| `MCP_AUTH_TOKEN` enforcement     | `process.exit(1)` при отсутствии токена в production                     |
| Non-root container               | Production-образ запускается от `mcp:1001`                                |
| Content-Type validation          | Проверка `application/json` перед `JSON.parse()`                          |
| 400 vs 500                       | Ошибки парсинга JSON → `400 Bad Request`, не `500`                        |
| Secrets redaction                | Секреты и полный diff-контент никогда не попадают в логи                  |
| Global error handlers            | `unhandledRejection`/`uncaughtException` → log + `process.exit(1)`       |
| Graceful shutdown                | `SIGTERM`/`SIGINT` → drain → выход за 10 с                                |

---

## Документация

| Файл                    | Описание                                                            |
| ----------------------- | ------------------------------------------------------------------- |
| [docs/tools.md](docs/tools.md)           | Справочник инструментов: параметры, примеры, curl   |
| [docs/perplexity.md](docs/perplexity.md) | Интеграция с AI-клиентами (Claude, Cursor, VS Code, JetBrains) |
| [docs/deployment.md](docs/deployment.md) | Развёртывание: Docker Compose, Swarm, Node.js + systemd |
| [docs/development.md](docs/development.md) | Разработка: dev-shell, добавление инструментов, соглашения |
| [docs/debugging.md](docs/debugging.md)   | Отладка: логи, коды ошибок, типичные проблемы         |
| [CHANGELOG.md](CHANGELOG.md)             | История изменений (Keep a Changelog)                  |

---

## Лицензия

MIT

Подготовка origin pin, безопасная миграция и запрет redirects: [граница credentials](docs/credential-origin-boundary.md). Изменения клиента намеренно fail-closed для старого profile без origin pin.
