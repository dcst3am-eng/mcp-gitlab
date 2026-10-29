# Отладка GitLab MCP Server

---

## Содержание

1. [Формат логов](#формат-логов)
2. [Уровни логирования](#уровни-логирования)
3. [Health Check](#health-check)
4. [Коды ошибок](#коды-ошибок)
5. [Типичные проблемы](#типичные-проблемы)
6. [Отладка HTTP-режима](#отладка-http-режима)
7. [Отладка Stdio-режима](#отладка-stdio-режима)
8. [Просмотр логов Docker](#просмотр-логов-docker)

---

## Формат логов

Все логи — структурированный JSON (pino), направляются в `stderr`.

### Анатомия записи лога

```json
{
  "level": "INFO",
  "time": "2026-05-28T10:23:45.123Z",
  "service": "gitlab-mcp-server",
  "correlationId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "msg": "Received MCP request: tools/call"
}
```

| Поле            | Тип    | Описание                                                          |
| --------------- | ------ | ----------------------------------------------------------------- |
| `level`         | string | Уровень: `DEBUG`, `INFO`, `WARN`, `ERROR`                         |
| `time`          | string | ISO 8601 timestamp                                                |
| `service`       | string | Всегда `gitlab-mcp-server`                                        |
| `correlationId` | string | UUID v4, уникален для каждого HTTP-запроса (AsyncLocalStorage)    |
| `msg`           | string | Читаемое сообщение о событии                                      |
| `error`         | object | Присутствует при `ERROR`: `{ message, stack }`                    |

---

## Уровни логирования

| Уровень | Числовой | Когда используется                                          |
| ------- | -------- | ----------------------------------------------------------- |
| `debug` | 20       | Детальная трассировка (rate limiter, pagination loop и т.д.) |
| `info`  | 30       | Нормальные события: старт, запросы, shutdown                |
| `warn`  | 40       | Нештатные, но не критичные ситуации (dev-token, retry)      |
| `error` | 50       | Ошибки, требующие внимания: API failures, падение процесса  |

Управление уровнем через переменную окружения:

```bash
LOG_LEVEL=debug  # Показать все логи включая debug
LOG_LEVEL=warn   # Только предупреждения и ошибки (тихий production)
```

---

## Health Check

```bash
curl -s http://localhost:3000/health | jq
# {"status":"ok","version":"1.0.0"}
```

### Если `/health` недоступен

| Симптом                         | Причина                                | Решение                                       |
| ------------------------------- | -------------------------------------- | --------------------------------------------- |
| `Connection refused`            | Процесс не запустился или упал         | `docker compose logs gitlab-mcp`              |
| Долгий ответ (>5 s)             | Сервер перегружен или завис            | Проверить CPU/memory, перезапустить           |
| `401 Unauthorized`              | Health endpoint не должен требовать auth | Проверить версию — это баг, см. `server.ts`  |
| Контейнер `unhealthy`           | `/health` возвращает не `200`          | Проверить логи + переменные окружения         |

---

## Коды ошибок

Все ошибки возвращаются в формате `{ isError: true, content: [{ type: 'text', text: '...' }] }`.

| Код                      | HTTP-статус GitLab | Причина                                    | Решение                                               |
| ------------------------ | ------------------ | ------------------------------------------ | ----------------------------------------------------- |
| `GITLAB_AUTH_ERROR`      | 401 / 403          | Неверный, просроченный или удалённый PAT   | Сгенерировать новый PAT в GitLab → обновить секрет    |
| `GITLAB_API_ERROR`       | 404, 422, 5xx      | Ресурс не найден или ошибка сервера GitLab | Проверить `projectId` / `mrIid`; смотреть `context`   |
| `GITLAB_NETWORK_ERROR`   | —                  | DNS, Connection refused, RST               | Проверить `GITLAB_BASE_URL`; доступность сети         |
| `GITLAB_TIMEOUT_ERROR`   | —                  | GitLab не ответил за 30 секунд             | Проверить нагрузку на GitLab; повторить запрос        |
| `CONFIRMATION_REQUIRED`  | —                  | Мутирующий инструмент без `confirm: true`  | Передать `"confirm": true` в аргументах               |

---

## Типичные проблемы

---

### 1. `GITLAB_AUTH_ERROR` — 401 при любом запросе

**Симптом**: все инструменты возвращают ошибку с кодом `GITLAB_AUTH_ERROR`.

**Причина**: PAT истёк, удалён или не имеет нужных прав (`api`, `read_repository`).

**Диагностика**:
```bash
# Проверить токен напрямую
curl -H "Authorization: Bearer glpat-your-token" \
  https://gitlab.example.com/api/v4/user
# Если вернётся {"message":"401 Unauthorized"} — токен невалиден
```

**Решение**: создать новый PAT в GitLab → User Settings → Access Tokens (scopes: `api`, `read_repository`) → обновить `.secrets/gitlab_token`.

---

### 2. `GITLAB_API_ERROR` 404 — MR или проект не найден

**Симптом**: `get_mr_details`, `get_mr_diff` и другие возвращают 404.

**Причина**: неверный `projectId` (чувствителен к регистру и слэшам) или `mrIid`.

**Диагностика**:
```bash
# Проверить проект
curl -H "Authorization: Bearer glpat-your-token" \
  "https://gitlab.example.com/api/v4/projects/namespace%2Fproject"

# Проверить MR
curl -H "Authorization: Bearer glpat-your-token" \
  "https://gitlab.example.com/api/v4/projects/namespace%2Fproject/merge_requests/42"
```

**Решение**: уточнить `projectId` — использовать URL-encoded путь (`namespace%2Fproject` или передавать как `namespace/project`, SDK сам кодирует).

---

### 3. `GITLAB_NETWORK_ERROR` — сетевая ошибка

**Симптом**: ошибка с кодом `GITLAB_NETWORK_ERROR`, сообщение `Connection refused` или `ENOTFOUND`.

**Причина**: неверный `GITLAB_BASE_URL` или сеть недоступна из контейнера.

**Диагностика**:
```bash
# Внутри контейнера
docker compose --profile dev run --rm gitlab-mcp-bash sh -c \
  "curl -s ${GITLAB_BASE_URL}/version"
```

**Решение**: проверить `GITLAB_BASE_URL` в `.env`; убедиться, что контейнер имеет сетевой доступ к GitLab.

---

### 4. `GITLAB_TIMEOUT_ERROR` — таймаут 30 секунд

**Симптом**: инструмент завершается с `GITLAB_TIMEOUT_ERROR` примерно через 30 секунд.

**Причина**: GitLab server перегружен, слишком большой diff/файл, медленная сеть.

**Диагностика**:
```bash
# Проверить время ответа
time curl -H "Authorization: Bearer glpat-your-token" \
  "https://gitlab.example.com/api/v4/projects/ns%2Fproj/merge_requests/1"
```

**Решение**: повторить запрос позже; для больших диффов убедиться, что включен fallback (`get_mr_diff` использует 3-уровневый fallback автоматически).

---

### 5. `CONFIRMATION_REQUIRED` — мутирующий инструмент

**Симптом**: `post_review_comment`, `create_mr_draft_comment` или `approve_mr` возвращают ошибку без вызова API.

**Причина**: не передан параметр `confirm: true`.

**Решение**: добавить `"confirm": true` в аргументы вызова. Это намеренная защита от случайных мутаций.

---

### 6. Отсутствует `MCP_AUTH_TOKEN` в production

**Симптом**: при `NODE_ENV=production` сервер **не стартует**, в логах: `MCP_AUTH_TOKEN not configured. Refusing to start...`

**Причина**: не настроен токен авторизации HTTP-эндпоинта.

**Решение**:
```bash
# Сгенерировать токен
openssl rand -hex 24 > .secrets/mcp_auth_token
# Или через переменную окружения
export MCP_AUTH_TOKEN=$(openssl rand -hex 24)
```

---

### 7. Ответ обрезан `[truncated]`

**Симптом**: в конце ответа инструмента есть текст `[... truncated ...]` или аналогичный.

**Причина**: ответ превысил 200 000 символов — защита контекстного окна LLM.

**Решение**: использовать более специфичные фильтры:
- `list_open_mrs` — использовать фильтрацию по статусу или проекту
- `search_mrs` — уточнить критерии поиска
- `get_mr_diff` — для очень большого MR попробовать `get_source_file` для конкретных файлов

---

### 8. `get_mr_diff` возвращает пустой или некорректный diff

**Симптом**: diff пустой или не в унифицированном формате.

**Причина**: все три fallback-стратегии не вернули валидный diff (MR без изменений или ошибки API).

**Диагностика**: проверить лог с `LOG_LEVEL=debug` — там будут видны попытки каждого fallback:
```bash
docker compose logs gitlab-mcp | grep "diff" | jq '.'
```

---

## Отладка HTTP-режима

### Прямой вызов с X-Correlation-Id

```bash
CORR_ID=$(uuidgen)
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer your_mcp_auth_token" \
  -H "Content-Type: application/json" \
  -H "X-Correlation-Id: $CORR_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "list_open_mrs",
      "arguments": { "projectId": "namespace/project", "state": "opened" }
    },
    "id": 1
  }' | jq '.'
```

### Фильтрация логов по correlationId

```bash
# Docker
docker compose logs gitlab-mcp | grep "$CORR_ID"

# Через jq (структурированный JSON)
docker compose logs gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | select(.correlationId == "'"$CORR_ID"'")'
```

### Проверка аутентификации

```bash
# Должен вернуть 401
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000 \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'

# Должен вернуть 415
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000 \
  -H "Authorization: Bearer your_token"
```

---

## Отладка Stdio-режима

В Stdio-режиме все логи идут в `stderr`, не мешая MCP-протоколу в `stdout`.

### Перенаправление stderr в файл

```bash
node dist/server.js --stdio 2>debug.log
# или в dev-режиме
npm run dev -- --stdio 2>debug.log
```

### Включить debug-уровень логирования

```bash
LOG_LEVEL=debug node dist/server.js --stdio 2>debug.log
```

### Анализ лог-файла

```bash
# Все ошибки
cat debug.log | jq 'select(.level == "ERROR")'

# Все события с конкретным correlationId
cat debug.log | jq 'select(.correlationId == "your-uuid")'

# Только сообщения о таймаутах
cat debug.log | jq 'select(.msg | contains("timeout"))'
```

---

## Просмотр логов Docker

### Real-time логи

```bash
# Последние 100 строк + следить за новыми
docker compose logs --tail=100 -f gitlab-mcp
```

### Фильтрация через jq

```bash
# Только ошибки
docker compose logs gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | select(.level == "ERROR")'

# Ошибки за последний час
docker compose logs --since 1h gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | select(.level == "ERROR") | {time, msg, error}'

# Все таймауты
docker compose logs gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | select(.msg | test("timeout|TIMEOUT"; "i"))'

# Статистика уровней (сколько INFO, WARN, ERROR)
docker compose logs gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | .level' | sort | uniq -c
```

### Экспорт логов

```bash
docker compose logs gitlab-mcp > gitlab-mcp-$(date +%Y%m%d).log
```
