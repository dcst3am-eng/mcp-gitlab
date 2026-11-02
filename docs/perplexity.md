# Интеграция GitLab MCP Server с AI-клиентами

Сервер поддерживает протокол **Stdio** — запускается как локальный процесс, общение через `stdin`/`stdout`.  
Для активации Stdio-режима используется флаг `--stdio`.

---

## Содержание

1. [Токены: приоритет источников](#токены-приоритет-источников)
2. [Perplexity / Claude Desktop](#perplexity--claude-desktop)
3. [Cursor](#cursor)
4. [VS Code GitHub Copilot](#vs-code-github-copilot)
5. [JetBrains AI Assistant](#jetbrains-ai-assistant)
6. [PHPStorm (устаревший формат)](#phpstorm-устаревший-формат)
7. [Как это работает](#как-это-работает)

---

## Токены: приоритет источников

`GitLabClient` ищет токен в следующем порядке:

```
┌───────────┬────────────────────────────────────┬──────────────────────────┐
│ Приоритет │ Источник                           │ Рекомендуется для        │
├───────────┼────────────────────────────────────┼──────────────────────────┤
│ 1         │ Docker Secret                      │ Docker Swarm/production   │
│           │ /run/secrets/gitlab_token          │                          │
├───────────┼────────────────────────────────────┼──────────────────────────┤
│ 2         │ Локальный файл                     │ Локальная разработка     │
│           │ ./.secrets/gitlab_token            │                          │
├───────────┼────────────────────────────────────┼──────────────────────────┤
│ 3         │ Переменная окружения               │ Perplexity, Cursor,      │
│           │ GITLAB_TOKEN                       │ VS Code, JetBrains, CI/CD│
└───────────┴────────────────────────────────────┴──────────────────────────┘
```

> **Рекомендуется использовать `GITLAB_TOKEN` env var** — образ остаётся чистым и переносимым,
> каждый пользователь передаёт свой токен в команде запуска.

---

## Perplexity / Claude Desktop

### Вариант A: через переменные окружения (рекомендуется)

Собираем образ один раз, каждый пользователь подставляет свои токены.

**Сборка (один раз):**

```bash
docker build -t gitlab-mr-review-mcp .
```

**Конфиг для Perplexity / Claude Desktop:**

```json
{
  "command": "docker",
  "args": [
    "run", "-i", "--rm",
    "--network", "host",
    "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
    "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
    "gitlab-mr-review-mcp",
    "node", "dist/server.js", "--stdio"
  ]
}
```

> Замените `GITLAB_BASE_URL` на URL вашего GitLab, `GITLAB_TOKEN` — на ваш PAT (scope: `api`).

### Вариант Б: через монтирование `.secrets/`

```json
{
  "command": "docker",
  "args": [
    "run", "-i", "--rm",
    "--network", "host",
    "-v", "/Users/yourname/Projects/GitLab/.secrets:/app/.secrets:ro",
    "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
    "gitlab-mr-review-mcp",
    "node", "dist/server.js", "--stdio"
  ]
}
```

Файлы в `.secrets/`:

```
.secrets/
  gitlab_token      # GitLab PAT (scopes: api, read_repository)
  mcp_auth_token    # Токен для HTTP-режима (не нужен в Stdio)
```

### Вариант В: Node.js (локальная сборка)

```bash
npm install && npm run build
```

```json
{
  "command": "node",
  "args": ["/path/to/project/dist/server.js", "--stdio"],
  "env": {
    "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
    "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
  }
}
```

---

## Cursor

Cursor поддерживает MCP-серверы через конфигурационный файл.

### Расположение конфига

- **Workspace**: `.cursor/mcp.json` (только текущий проект)
- **Global**: `~/.cursor/mcp.json` (все проекты)

### Конфиг (Docker)

```json
{
  "mcpServers": {
    "gitlab-reviewer": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "--network", "host",
        "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
        "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
        "gitlab-mr-review-mcp",
        "node", "dist/server.js", "--stdio"
      ]
    }
  }
}
```

### Конфиг (Node.js, локальная сборка)

```json
{
  "mcpServers": {
    "gitlab-reviewer": {
      "command": "node",
      "args": ["/path/to/project/dist/server.js", "--stdio"],
      "env": {
        "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
        "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
      }
    }
  }
}
```

### Перезагрузка конфига

После изменения `.cursor/mcp.json`:
**Settings → MCP** → кнопка «Reload» рядом с сервером.

---

## VS Code GitHub Copilot

VS Code поддерживает MCP через расширение GitHub Copilot (версия ≥ 1.99).

### Расположение конфига

- **Workspace**: `.vscode/mcp.json` (только текущий проект; рекомендуется)
- **Global (User Settings)**: `~/.config/Code/User/settings.json`

### `.vscode/mcp.json` (workspace, Docker)

```json
{
  "servers": {
    "gitlab-reviewer": {
      "type": "stdio",
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "--network", "host",
        "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
        "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
        "gitlab-mr-review-mcp",
        "node", "dist/server.js", "--stdio"
      ]
    }
  }
}
```

### `.vscode/mcp.json` (workspace, Node.js)

```json
{
  "servers": {
    "gitlab-reviewer": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/project/dist/server.js", "--stdio"],
      "env": {
        "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
        "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
      }
    }
  }
}
```

### Через `settings.json` (global)

```json
{
  "github.copilot.chat.mcp.servers": {
    "gitlab-reviewer": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/project/dist/server.js", "--stdio"],
      "env": {
        "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
        "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
      }
    }
  }
}
```

> После изменения конфига перезапустите VS Code или выполните
> **Developer: Reload Window** из Command Palette.

---

## JetBrains AI Assistant

JetBrains IDE (IntelliJ IDEA, PHPStorm, WebStorm и др.) поддерживают MCP через
плагин AI Assistant (версия ≥ 242.x).

### Конфиг через поле `mcpServers`

В настройках AI Assistant → MCP Servers:

```json
{
  "mcpServers": {
    "gitlab-reviewer": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "--network", "host",
        "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
        "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
        "gitlab-mr-review-mcp",
        "node", "dist/server.js", "--stdio"
      ]
    }
  }
}
```

### Если плагин поддерживает отдельное поле `env`

```json
{
  "command": "docker",
  "args": [
    "run", "-i", "--rm",
    "--network", "host",
    "gitlab-mr-review-mcp",
    "node", "dist/server.js", "--stdio"
  ],
  "env": {
    "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
    "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
  }
}
```

### Node.js вариант (без Docker)

```json
{
  "mcpServers": {
    "gitlab-reviewer": {
      "command": "node",
      "args": ["/path/to/project/dist/server.js", "--stdio"],
      "env": {
        "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
        "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
      }
    }
  }
}
```

---

## PHPStorm (устаревший формат)

Для версий до унификации формата AI Assistant плагина:

```json
{
  "mcpServers": {
    "gitlab-reviewer": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "-e", "GITLAB_BASE_URL=https://gitlab.example.com/api/v4",
    "-e", "GITLAB_ALLOWED_ORIGIN=https://gitlab.example.com",
        "-e", "GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx",
        "gitlab-mr-review-mcp",
        "node", "dist/server.js", "--stdio"
      ]
    }
  }
}
```

Если плагин поддерживает отдельное поле `env`:

```json
{
  "command": "docker",
  "args": ["run", "-i", "--rm", "gitlab-mr-review-mcp", "node", "dist/server.js", "--stdio"],
  "env": {
    "GITLAB_BASE_URL": "https://gitlab.example.com/api/v4",
    "GITLAB_ALLOWED_ORIGIN": "https://gitlab.example.com",
    "GITLAB_TOKEN": "glpat-xxxxxxxxxxxxxxxxxxxx"
  }
}
```

---

## Как это работает

- Флаг `--stdio` переключает сервер из HTTP-режима (порт 3000) в Stdio-режим.
- В Stdio-режиме все логи направляются на **`stderr`**, чтобы не мешать MCP-протоколу в `stdout`.
- `GitLabClient` создаётся один раз при старте; токен читается согласно таблице приоритетов выше.
- Все запросы к GitLab API имеют таймаут **30 с**; при превышении инструмент возвращает `GITLAB_TIMEOUT_ERROR`.
- `MCP_AUTH_TOKEN` нужен **только в HTTP-режиме** — в `--stdio` не проверяется.
- `Authorization: Bearer` в конфиге AI-клиента — это Bearer-токен для **HTTP-режима** (не GitLab PAT).
  В Stdio-режиме MCP-аутентификация не используется.
