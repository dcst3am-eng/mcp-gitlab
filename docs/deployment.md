# Развёртывание GitLab MCP Server

---

## Содержание

1. [Вариант A: Docker Compose (production)](#вариант-a-docker-compose-production)
2. [Вариант B: Docker Swarm](#вариант-b-docker-swarm)
3. [Вариант C: Node.js без Docker](#вариант-c-nodejs-без-docker)
4. [Health Check](#health-check)
5. [Graceful Shutdown](#graceful-shutdown)
6. [Ротация секретов](#ротация-секретов)
7. [Приоритет токенов](#приоритет-токенов)

---

## Вариант A: Docker Compose (production)

### 1. Подготовьте секреты

```bash
mkdir -p .secrets

# GitLab Personal Access Token (scopes: api, read_repository)
echo "glpat-xxxxxxxxxxxxxxxxxxxx" > .secrets/gitlab_token

# MCP Auth Token (защита HTTP-эндпоинта)
openssl rand -hex 24 > .secrets/mcp_auth_token
```

> ⚠️ Папка `.secrets/` добавлена в `.gitignore` — никогда не коммитьте секреты.

### 2. Создайте `.env` файл

```bash
cp .env.example .env  # если файл существует, иначе создайте вручную
```

Минимальное содержимое `.env`:

```env
# Явно заданный API URL и независимый origin pin (fallback отсутствует)
GITLAB_BASE_URL=https://gitlab.yourcompany.com/api/v4
GITLAB_ALLOWED_ORIGIN=https://gitlab.yourcompany.com

# Уровень логирования: debug | info | warn | error
LOG_LEVEL=info
```

### 3. Запустите сервис

```bash
docker compose up -d
```

### 4. Проверьте работоспособность

```bash
# Health endpoint (без авторизации)
curl http://localhost:3000/health
# {"status":"ok","version":"1.0.0"}

# Проверка логов
docker compose logs -f gitlab-mcp
```

### 5. Остановите сервис

```bash
docker compose down
```

---

## Вариант B: Docker Swarm

### Создайте Docker Secrets

```bash
echo "glpat-xxxxxxxxxxxxxxxxxxxx" | docker secret create gitlab_token -
openssl rand -hex 24 | docker secret create mcp_auth_token -
```

### Соберите и запушьте образ

```bash
docker build -t registry.yourcompany.com/gitlab-mr-review-mcp:latest .
docker push registry.yourcompany.com/gitlab-mr-review-mcp:latest
```

### Создайте сервис

```bash
docker service create \
  --name gitlab-mcp \
  --publish 3000:3000 \
  --secret gitlab_token \
  --secret mcp_auth_token \
  --env LOG_LEVEL=info \
  --env GITLAB_BASE_URL=https://gitlab.yourcompany.com/api/v4 \
  --env GITLAB_ALLOWED_ORIGIN=https://gitlab.yourcompany.com \
  --env NODE_ENV=production \
  --restart-condition on-failure \
  --restart-max-attempts 3 \
  registry.yourcompany.com/gitlab-mr-review-mcp:latest
```

### Проверьте статус

```bash
docker service ls
docker service logs gitlab-mcp
```

### Масштабирование

```bash
# Горизонтальное масштабирование (несколько реплик)
docker service scale gitlab-mcp=3
```

> **Примечание**: в режиме нескольких реплик каждый экземпляр имеет свой независимый
> Token Bucket для rate limiting — это допустимо, так как GitLab лимитирует по токену,
> а не по IP сервиса.

---

## Вариант C: Node.js без Docker

### Требования

- Node.js ≥ 22.0.0
- npm ≥ 10.0.0

### Установка и сборка

```bash
npm ci
npm run build
```

### Подготовьте секреты

```bash
mkdir -p .secrets
echo "glpat-xxxxxxxxxxxxxxxxxxxx" > .secrets/gitlab_token
openssl rand -hex 24 > .secrets/mcp_auth_token
```

Или через переменные окружения:

```bash
export GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx
export MCP_AUTH_TOKEN=$(openssl rand -hex 24)
export GITLAB_BASE_URL=https://gitlab.yourcompany.com/api/v4
export GITLAB_ALLOWED_ORIGIN=https://gitlab.yourcompany.com
export NODE_ENV=production
```

### Запуск HTTP-режима

```bash
node dist/server.js
# Сервер слушает на порту 3000
```

### Запуск Stdio-режима

```bash
node dist/server.js --stdio
```

### Запуск через systemd

Создайте unit-файл `/etc/systemd/system/gitlab-mcp.service`:

```ini
[Unit]
Description=GitLab MCP Server
After=network.target
Wants=network-online.target

[Service]
Type=simple
User=mcp
WorkingDirectory=/opt/gitlab-mcp
ExecStart=/usr/bin/node /opt/gitlab-mcp/dist/server.js
Restart=on-failure
RestartSec=5s
StandardOutput=journal
StandardError=journal
SyslogIdentifier=gitlab-mcp

# Секреты через env-файл (защитите права: chmod 600)
EnvironmentFile=/opt/gitlab-mcp/.env.production

[Install]
WantedBy=multi-user.target
```

Активация:

```bash
sudo systemctl daemon-reload
sudo systemctl enable gitlab-mcp
sudo systemctl start gitlab-mcp
sudo systemctl status gitlab-mcp
```

---

## Health Check

`GET /health` — доступен без авторизации, используется для мониторинга и оркестраторов.

**Формат ответа:**

```json
{
  "status": "ok",
  "version": "1.0.0"
}
```

| HTTP-статус | Значение                    |
| ----------- | --------------------------- |
| `200`       | Сервер работает нормально   |
| Нет ответа  | Процесс упал или не стартовал |

**Пример использования в Docker Compose:**

```yaml
healthcheck:
  test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
  interval: 30s
  timeout: 5s
  retries: 3
  start_period: 10s
```

> Если `/health` недоступен — см. раздел [Отладка](debugging.md#health-check).

---

## Graceful Shutdown

Сервер корректно завершает работу при получении `SIGTERM` или `SIGINT`, давая
in-flight запросам возможность завершиться:

```
SIGTERM / SIGINT
      │
      ▼
server.close()          ← перестаём принимать новые соединения
      │
      ▼
drain connections       ← ждём завершения текущих запросов
      │
    ┌─┴────────────────────────────┐
    │                              │
  < 10 s                        ≥ 10 s
    │                              │
    ▼                              ▼
process.exit(0)          process.exit(1)
(штатный выход)          (принудительный выход — force timeout)
```

Глобальные обработчики необработанных ошибок:

```
unhandledRejection  ──► log.error() ──► process.exit(1)
uncaughtException   ──► log.error() ──► process.exit(1)
```

---

## Ротация секретов

### GitLab Token

1. Откройте GitLab → User Settings → Access Tokens
2. Создайте новый PAT с теми же правами (`api`, `read_repository`)
3. Запишите его в секрет:

   ```bash
   # Docker Compose
   echo "glpat-new-token-value" > .secrets/gitlab_token
   docker compose restart gitlab-mcp

   # Docker Swarm
   echo "glpat-new-token-value" | docker secret create gitlab_token_v2 -
   docker service update --secret-rm gitlab_token --secret-add gitlab_token_v2 gitlab-mcp

   # systemd
   sed -i 's/GITLAB_TOKEN=.*/GITLAB_TOKEN=glpat-new-token-value/' /opt/gitlab-mcp/.env.production
   sudo systemctl restart gitlab-mcp
   ```

4. Удалите старый PAT в GitLab

### MCP Auth Token

```bash
NEW_TOKEN=$(openssl rand -hex 24)

# Docker Compose
echo "$NEW_TOKEN" > .secrets/mcp_auth_token
docker compose restart gitlab-mcp

# Обновите токен во всех MCP-клиентах (Perplexity, Claude Desktop и т.д.)
```

---

## Приоритет токенов

`GitLabClient` и `getMcpAuthToken()` ищут токены в следующем порядке:

```
┌─────────────────────┬──────────────────────────────────┬─────────────────────────┐
│ Приоритет           │ Источник                         │ Рекомендуется для       │
├─────────────────────┼──────────────────────────────────┼─────────────────────────┤
│ 1 (высший)          │ Docker Secret                    │ Docker Swarm/production │
│                     │ /run/secrets/gitlab_token        │                         │
├─────────────────────┼──────────────────────────────────┼─────────────────────────┤
│ 2                   │ Локальный файл                   │ Локальная разработка    │
│                     │ ./.secrets/gitlab_token          │                         │
├─────────────────────┼──────────────────────────────────┼─────────────────────────┤
│ 3 (низший)          │ Переменная окружения             │ CI/CD, Perplexity,      │
│                     │ GITLAB_TOKEN                     │ Cursor, VS Code         │
└─────────────────────┴──────────────────────────────────┴─────────────────────────┘
```

Тот же принцип для `MCP_AUTH_TOKEN`:
`/run/secrets/mcp_auth_token` → `./.secrets/mcp_auth_token` → `MCP_AUTH_TOKEN` env var

