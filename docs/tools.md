# Документация инструментов GitLab MCP Server

Этот сервер предоставляет набор инструментов для автоматизации процесса Code Review в GitLab через интерфейс MCP.

> **Ограничения ответа:** Инструменты, возвращающие списки (`list_open_mrs`, `search_mrs`, `get_mr_notes`), автоматически усекают ответ до **200 000 символов** (~50k токенов), если результат слишком велик. При срабатывании усечения в конце ответа появится пояснительное сообщение.

## Список инструментов

### 1. `list_open_mrs`

**Назначение:** Получение списка Merge Requests в проекте.

| Аргумент    | Тип    | Обязательный | Описание                                                              |
| ----------- | ------ | ------------ | --------------------------------------------------------------------- |
| `projectId` | string | ✅           | ID проекта или URL-encoded путь (например, `paritet/eparitet-admin`)  |
| `state`     | enum   | ✅           | Статус MR: `opened`, `closed`, `merged`, `all`. По умолчанию `opened` |

**Использование:** Первый шаг ревью — найти MR для анализа или проверить статус.

---

### 2. `get_mr_details`

**Назначение:** Получение полной информации о конкретном Merge Request.

| Аргумент    | Тип    | Обязательный | Описание                          |
| ----------- | ------ | ------------ | --------------------------------- |
| `projectId` | string | ✅           | ID или путь проекта               |
| `mrIid`     | number | ✅           | Внутренний ID (IID) мерж-реквеста |

**Использование:** Узнать заголовок, описание, авторов, целевую ветку и текущий статус MR.

---

### 3. `get_mr_diff`

**Назначение:** Получение всех изменений в MR в формате Unified Diff.

| Аргумент    | Тип    | Обязательный | Описание            |
| ----------- | ------ | ------------ | ------------------- |
| `projectId` | string | ✅           | ID или путь проекта |
| `mrIid`     | number | ✅           | IID мерж-реквеста   |

**Использование:** Основной инструмент для анализа изменений кода.

**Порядок fallback-стратегий:**

1. `GET /projects/:id/merge_requests/:iid.diff` — raw unified diff (быстрее всего)
2. `GET /projects/:id/merge_requests/:iid/diffs` — JSON API с пагинацией (поддерживает большие MR)
3. `GET /projects/:id/merge_requests/:iid/changes` — legacy API (финальный fallback)

Валидность raw-ответа проверяется регулярным выражением `/^diff --git /m`.

---

### 4. `get_source_file`

**Назначение:** Чтение содержимого конкретного файла из репозитория.

| Аргумент    | Тип    | Обязательный | Описание                          |
| ----------- | ------ | ------------ | --------------------------------- |
| `projectId` | string | ✅           | ID или путь проекта               |
| `filePath`  | string | ✅           | Полный путь к файлу в репозитории |
| `ref`       | string | ✅           | Ветка, тег или SHA коммита        |

**Ограничение:** Файлы размером более 5 MB не возвращаются (ошибка `isError: true`).

**Использование:** Получить полный контекст файла, если диффа недостаточно.

---

### 5. `post_review_comment`

**Назначение:** Добавление комментария к Merge Request (мутирующая операция).

| Аргумент    | Тип     | Обязательный | Описание                                         |
| ----------- | ------- | ------------ | ------------------------------------------------ |
| `projectId` | string  | ✅           | ID или путь проекта                              |
| `mrIid`     | number  | ✅           | IID мерж-реквеста                                |
| `body`      | string  | ✅           | Текст комментария                                |
| `filePath`  | string  | —            | Путь к файлу (добавляется в текст для контекста) |
| `line`      | number  | —            | Номер строки (добавляется в текст для контекста) |
| `confirm`   | boolean | ✅           | Явное подтверждение: должно быть `true`          |

**Использование:** Автоматическое оставление замечаний по результатам ревью.

---

### 6. `get_mr_notes`

**Назначение:** Получение плоского списка notes в Merge Request. Для связей между ответами и стабильных discussion IDs используйте `get_mr_review_context`.

| Аргумент        | Тип     | Обязательный | Описание                                                                   |
| --------------- | ------- | ------------ | -------------------------------------------------------------------------- |
| `projectId`     | string  | ✅           | ID или путь проекта                                                        |
| `mrIid`         | number  | ✅           | IID мерж-реквеста                                                          |
| `includeSystem` | boolean | ✅           | Включать системные сообщения (смена статусов, меток). По умолчанию `false` |

**Использование:** Просмотр отдельных notes. Этот инструмент не группирует ответы по discussion и не отвечает на комментарии.

---

### 7. `approve_mr`

**Назначение:** Одобрение (Approve) Merge Request (мутирующая операция).

| Аргумент    | Тип     | Обязательный | Описание                                |
| ----------- | ------- | ------------ | --------------------------------------- |
| `projectId` | string  | ✅           | ID или путь проекта                     |
| `mrIid`     | number  | ✅           | IID мерж-реквеста                       |
| `confirm`   | boolean | ✅           | Явное подтверждение: должно быть `true` |

**Использов��ние:** Завершающий шаг ревью, если код соответствует стандартам.

---

### 8. `search_mrs`

**Назначение:** Поиск Merge Requests по произвольным фильтрам.

| Аргумент           | Тип    | Обязательный | Описание                                                |
| ------------------ | ------ | ------------ | ------------------------------------------------------- |
| `projectId`        | string | ✅           | ID или путь проекта                                     |
| `search`           | string | —            | Поиск по заголовку и описанию (например, `PROJ-123`)    |
| `state`            | enum   | ✅           | `opened`, `closed`, `merged`, `all`. По умолчанию `all` |
| `authorUsername`   | string | —            | Фильтр по логину автора                                 |
| `assigneeUsername` | string | —            | Фильтр по логину исполнителя                            |
| `labels`           | string | —            | Метки через запятую (например, `"bug,backend"`)         |
| `sourceBranch`     | string | —            | Точное имя исходной ветки                               |

**Использование:** Универсальный поиск MR; поиск по номеру задачи в заголовке/описании.

---

### 9. `get_mrs_by_issue`

**Назначение:** Получение Merge Requests, явно связанных с конкретным GitLab Issue через API.

| Аргумент    | Тип    | Обязательный | Описание                                                 |
| ----------- | ------ | ------------ | -------------------------------------------------------- |
| `projectId` | string | ✅           | ID или путь проекта                                      |
| `issueIid`  | number | ✅           | Внутренний номер (IID) Issue (целое положительное число) |

**Использование:** Найти MR, связанные с задачей через `Closes #IID` или ручную привязку в GitLab.

> ⚠️ Требует GitLab Premium или GitLab.com — эндпоинт `related_merge_requests` недоступен в Community Edition.

---

### 10. `create_mr_draft_comment`

**Назначение:** Сохранить неопубликованный комментарий к MR для проверки в GitLab перед отправкой ревью.

| Аргумент    | Тип     | Обязательный | Описание                                                             |
| ----------- | ------- | ------------ | -------------------------------------------------------------------- |
| `projectId` | string  | ✅           | ID или путь проекта                                                  |
| `mrIid`     | number  | ✅           | IID мерж-реквеста                                                    |
| `body`      | string  | ✅           | Текст черновика                                                      |
| `filePath`  | string  | —            | Путь к файлу на новой стороне диффа; указывать вместе с `line`       |
| `oldPath`   | string  | —            | Путь к файлу до переименования; только вместе с `filePath` и `line`  |
| `line`      | number  | —            | Номер строки на новой стороне диффа; указывать вместе с `filePath`   |
| `confirm`   | boolean | ✅           | `true` разрешает **сохранить черновик**, но не публикует комментарий |

Без `filePath` и `line` создаётся общий комментарий к MR. С ними инструмент получает текущие `diff_refs` MR и создаёт комментарий с настоящей привязкой к строке. Если GitLab ещё не подготовил дифф, инструмент возвращает ошибку без создания общего комментария взамен.

В ответе возвращается ID черновика. Он виден в GitLab только владельцу токена, которым пользуется MCP-сервер. Проверьте черновики в **Your review** и отправьте ревью вручную. Инструмент публикации черновиков сервером не предоставляется.

```json
{
  "projectId": "namespace/project",
  "mrIid": 42,
  "body": "Проверьте обработку пустого ответа.",
  "filePath": "src/client.ts",
  "line": 73,
  "confirm": true
}
```

---

### 11. `get_mr_review_context`

**Назначение:** Read-only контекст конкретной версии MR для UER. Не создаёт notes и не меняет состояние GitLab.

| Аргумент        | Тип    | Обязательный | Описание                                            |
| --------------- | ------ | ------------ | --------------------------------------------------- |
| `projectId`     | string | ✅           | ID или полный путь проекта                          |
| `mrIid`         | number | ✅           | IID MR                                              |
| `diffVersionId` | number | —            | ID сохранённой diff version; по умолчанию последняя |

Возвращает проект и ветки, `diff_version` с точными `base_sha`, `target_sha` (`start_commit_sha`) и `head_sha`, отдельно `current.mr_head_sha` и `current.target_head_sha`, историю versions, текущие commits MR и discussions с полным набором replies и стабильными IDs. `retrieval` содержит источник и время чтения. Метаданные `diff` показывают `overflow`, `collapsed`, `too_large`, число файлов, `complete` и причины неполноты. Для исторической версии commits текущего MR нельзя считать её историческим набором commits.

Versions, commits и discussions читаются со всех страниц GitLab API. Если обязательный запрос, версия или SHA недоступны, инструмент возвращает `isError: true` без частичного контекста. Контекст более 200 000 символов также возвращается как ошибка `MR_CONTEXT_TOO_LARGE`, без усечения. Для очень больших MR требуется отдельный постраничный интерфейс. Текущие HEAD и версия diff не являются атомарным снимком: перед публикацией или выводом об актуальности MR проверьте их снова.

```json
{ "projectId": "smirnov_u/boxib", "mrIid": 6236 }
```

---

## Типичный сценарий ревью

Последовательность вызовов для полного code review:

```
1. list_open_mrs       → найти открытые MR в проекте
2. get_mr_details      → получить заголовок, описание, целевую ветку
3. get_mr_diff         → проанализировать изменения (unified diff)
4. get_source_file     → при необходимости — полный контекст конкретного файла
5. get_mr_notes        → прочитать существующие комментарии (чтобы не дублировать)
6. create_mr_draft_comment → сохранить замечания как черновики (confirm: true)
7. Проверка в GitLab → отредактировать черновики и отправить ревью вручную
```

`post_review_comment` остаётся доступен для немедленной публикации по явному запросу.

---

## Коды ошибок

При возникновении ошибки инструмент возвращает `{ isError: true, content: [{ type: 'text', text: '...' }] }`.

| Код                     | HTTP-статус GitLab | Причина                                    | Решение                                             |
| ----------------------- | ------------------ | ------------------------------------------ | --------------------------------------------------- |
| `GITLAB_AUTH_ERROR`     | 401 / 403          | Неверный или просроченный GitLab PAT       | Обновить `.secrets/gitlab_token` или `GITLAB_TOKEN` |
| `GITLAB_API_ERROR`      | 404, 422, 5xx      | Ресурс не найден или ошибка сервера GitLab | Проверить `projectId` и `mrIid`                     |
| `GITLAB_NETWORK_ERROR`  | —                  | DNS, Connection refused                    | Проверить `GITLAB_BASE_URL` и доступность сети      |
| `GITLAB_TIMEOUT_ERROR`  | —                  | GitLab не ответил за 30 секунд             | Повторить запрос; проверить нагрузку на GitLab      |
| `CONFIRMATION_REQUIRED` | —                  | Мутирующий инструмент без `confirm: true`  | Добавить `"confirm": true` в аргументы              |

Подробная диагностика каждого кода — в [docs/debugging.md](debugging.md#коды-ошибок).

---

## Быстрые примеры для проекта `smirnov_u/boxib`

Все вызовы ниже выполняются из корня репозитория. В JSON-RPC аргументы
называются `projectId` и `mrIid` (не `project_id` и `mr_iid`).

### Проверить активность MCP

Сначала проверьте HTTP-сервис:

```bash
curl -fsS http://localhost:3000/health | jq '.'
```

Затем выполните MCP-запрос `tools/list`. Если в ответе присутствует
`result.tools`, MCP-транспорт активен и инструменты зарегистрированы:

```bash
curl -fsS -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/list","params":{},"id":1}' \
  | jq '{jsonrpc, id, tools: [.result.tools[]?.name], error}'
```

Ожидаемый результат содержит имена вроде `list_open_mrs`, `get_mr_diff`,
`post_review_comment` и `approve_mr`. Ошибка `401` означает неверный
`MCP_AUTH_TOKEN`, а ошибка соединения — что сервер не запущен или порт
`3000` недоступен.

### Получить данные MR `!5739`

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_mr_details","arguments":{"projectId":"smirnov_u/boxib","mrIid":5739}},"id":1}' \
  | jq -r '.result.content[0].text'
```

### Получить diff MR `!5739`

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_mr_diff","arguments":{"projectId":"smirnov_u/boxib","mrIid":5739}},"id":2}' \
  | jq -r '.result.content[0].text'
```

### Получить комментарии MR

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_mr_notes","arguments":{"projectId":"smirnov_u/boxib","mrIid":5739,"includeSystem":false}},"id":3}' \
  | jq -r '.result.content[0].text'
```

### Прочитать файл из ветки `main`

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_source_file","arguments":{"projectId":"smirnov_u/boxib","filePath":"src/index.ts","ref":"main"}},"id":4}' \
  | jq -r '.result.content[0].text'
```

### Найти MR по задаче или ключевому слову

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"search_mrs","arguments":{"projectId":"smirnov_u/boxib","search":"BUGID-123","state":"all"}},"id":5}' \
  | jq -r '.result.content[0].text'
```

### Найти MR, связанные с Issue `#123`

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_mrs_by_issue","arguments":{"projectId":"smirnov_u/boxib","issueIid":123}},"id":6}' \
  | jq -r '.result.content[0].text'
```

### Оставить комментарий или одобрить MR

Операции изменяют данные в GitLab и требуют явного `"confirm": true`:

```bash
# Комментарий
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"post_review_comment","arguments":{"projectId":"smirnov_u/boxib","mrIid":5739,"body":"Проверено локально.","confirm":true}},"id":7}' \
  | jq '.'

# Одобрение
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer $(cat .secrets/mcp_auth_token)" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"approve_mr","arguments":{"projectId":"smirnov_u/boxib","mrIid":5739,"confirm":true}},"id":8}' \
  | jq '.'
```

---

## HTTP-режим: прямой вызов через curl

В HTTP-режиме все инструменты вызываются через `POST /` с JSON-RPC телом.
Требуется заголовок `Authorization: Bearer <mcp_auth_token>`.

### Базовый шаблон

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer your_mcp_auth_token" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "TOOL_NAME",
      "arguments": { }
    },
    "id": 1
  }' | jq '.'
```

### Пример: `list_open_mrs`

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer your_mcp_auth_token" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "list_open_mrs",
      "arguments": { "projectId": "namespace/project", "state": "opened" }
    },
    "id": 1
  }' | jq -r '.result.content[0].text'
```

### Пример: `post_review_comment` (мутирующий)

```bash
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer your_mcp_auth_token" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "post_review_comment",
      "arguments": {
        "projectId": "namespace/project",
        "mrIid": 42,
        "body": "Пожалуйста, добавьте обработку ошибок.",
        "confirm": true
      }
    },
    "id": 2
  }' | jq '.'
```

### Формат успешного ответа

```json
{
  "jsonrpc": "2.0",
  "result": {
    "content": [{ "type": "text", "text": "[ данные инструмента ]" }]
  },
  "id": 1
}
```

### Формат ответа с ошибкой

```json
{
  "jsonrpc": "2.0",
  "result": {
    "content": [{ "type": "text", "text": "Error: Not found" }],
    "isError": true
  },
  "id": 1
}
```

### X-Correlation-Id — трейсинг запросов

Передайте собственный `correlationId` через заголовок `X-Correlation-Id` для отслеживания
конкретного запроса в логах:

```bash
CORR_ID=$(uuidgen)
curl -s -X POST http://localhost:3000 \
  -H "Authorization: Bearer your_mcp_auth_token" \
  -H "Content-Type: application/json" \
  -H "X-Correlation-Id: $CORR_ID" \
  -d '{ "jsonrpc":"2.0","method":"tools/call","params":{"name":"list_open_mrs","arguments":{"projectId":"ns/proj","state":"opened"}},"id":1 }' \
  | jq '.'

# Фильтровать связанные логи
docker compose logs gitlab-mcp 2>&1 | \
  jq -R 'try fromjson | select(.correlationId == "'"$CORR_ID"'")'
```

## Ответ и закрытие существующего discussion

`create_mr_discussion_reply` и `resolve_mr_discussion` доступны только отдельному
профилю `MCP_CAPABILITY_PROFILE=discussion_writer` при
`GITLAB_DISCUSSION_WRITE_ENABLED=true`. Профили reviewer, state_writer,
review_publisher и legacy этих инструментов не получают.

Общие обязательные аргументы:

| Аргумент           | Тип     | Назначение                                                                       |
| ------------------ | ------- | -------------------------------------------------------------------------------- |
| `projectId`        | string  | Числовой ID проекта                                                              |
| `mrIid`            | number  | IID существующего MR                                                             |
| `discussionId`     | string  | ID существующего discussion                                                      |
| `expectedRevision` | object  | `base_sha`, `start_sha`, `head_sha`, `target_branch_head_sha`, `diff_version_id` |
| `confirm`          | boolean | Требуется `true`                                                                 |

`create_mr_discussion_reply` дополнительно принимает `body` (1–5000 символов).
Перед POST проверяет discussion, текущую ревизию и существующие ответы. Совпадение
текста либо устойчивого маркера `<!-- UER-RES/v1:... -->` проверяется вместе с
автором. Повтор возвращает прежний Note ID; конфликт маркера отклоняется.
Успех содержит `id`, `discussion_id`, `verified: true` и подтверждается GET того
же discussion. Транспортный POST не повторяется автоматически. Потерянный ответ
сверяется с GitLab; если подтвердить Note ID нельзя, возвращается ошибка и
требуется повторное чтение перед дальнейшими действиями.

`resolve_mr_discussion` выполняет `PUT` с `resolved=true`, только если resolvable
notes ещё открыты, и подтверждает итог отдельным GET. Уже закрытый discussion
возвращает `already_resolved: true` без PUT. Успешный ответ содержит `id`,
`resolved: true`, `verified: true`. При неопределённом PUT также сначала читается
GitLab. Обе операции отклоняют изменившуюся ревизию. Полный discussion больше
200 000 символов отклоняется без усечения, чтобы не скрыть возможный дубликат.

UER использует существующие TrustedContext, IdentityPolicy и HybridExecutor.
Для технического follow-up разрешённый оператор передаёт текст, сверенный с
Evidence восстановленного State; маркер связывает snapshot ID и Finding ID.
State остаётся неизменным. Подписанная Hybrid Policy должна отдельно разрешать
reply и resolve. Наличие capability само по себе не даёт workflow разрешения.
Сериализация защищает параллельные вызовы в одном MCP-процессе; между разными
процессами оператор должен запускать один контролируемый workflow для discussion.

## UER: controlled Approval и discussion freshness

`get_mr_approval_context` читает фактические actor/membership, ревизии, MR approval state, settings/rules и готовность diff. Не утверждает, что выполнены независимое ревью, Evidence Validation или CI. При непроверенной edition/revision и недоступных обязательных EE settings/rules возвращает `constraints_verified=false`. Точная подтверждённая CE версия использует отдельный source-backed capability profile, описанный ниже.

`approve_mr_revision_checked` доступен с `MCP_CAPABILITY_PROFILE=mr_approver` или `interactive` и `GITLAB_APPROVAL_WRITE_ENABLED=true`. Вход: numeric `projectId`, positive `mrIid`, `confirm=true`, полный `expectedRevision` (`base_sha`, `start_sha`, `head_sha`, `target_branch_head_sha`, `diff_version_id`). Перед POST проверяет actual actor, effective approval permissions, author/committer restrictions, reauthentication, collected diff с `patch_id_sha`, отсутствие незавершённой синхронизации и актуальные revisions. POST `/approve` передаёт `sha`, без transport retries. После записи повторно читает approvals и revision; успех требует actual approving user на том же HEAD. Повтор распознаёт уже применённое действие. Legacy `approve_mr` не используется как fallback. Подписанную policy и технические gate проверяет parent Toolkit; низкоуровневый tool не заменяет их.

В профиле `interactive` для `get_mr_approval_context` и `approve_mr_revision_checked` можно передать `expectedTargetBranch`. В этом режиме имя целевой ветки должно совпасть, а продвижение её HEAD допустимо при неизменном проверенном diff. Поле `target_branch_head_sha` остаётся в снимке для диагностики. Без `expectedTargetBranch` проверка HEAD целевой ветки остаётся строгой. Остальные профили отклоняют этот аргумент.

### Чтение pipeline по коммиту

- `list_project_pipelines` принимает `projectId`, точное имя ветки `ref` и полный `sha`. Возвращает список push pipeline с этими параметрами, включая `id`, `project_id`, `ref`, `sha`, `status` и `source`. Пустой массив означает, что подходящего pipeline пока нет. Для проверки job передачи на тест используйте ID pipeline нужного merge-коммита.
- `list_pipeline_jobs` принимает `projectId` и `pipelineId`. Возвращает задания, включая повторные запуски.

Для `create_mr_discussion_reply` и `resolve_mr_discussion` добавлен необязательный `expectedDiscussionSha256`: SHA-256 UTF-8 JSON-массива `[id, author.id, body, updated_at или null, system===true]` по всем notes в порядке API. Toolkit передаёт digest оценённых notes. MCP сверяет его и повторно читает discussion после revision/identity read перед записью. GitLab не предоставляет атомарный conditional PUT по digest, поэтому короткое внешнее окно гонки остаётся; изменение HEAD при Approval дополнительно защищено серверным параметром `sha`.

Новый write profile не активирован глобально. Reviewer остаётся read-only, Merge capability не добавлена. Контрольный live write E2E требует отдельного разрешённого policy scope и подтверждения объекта; диагностика `388!6266` выполнялась только в preflight и закончилась ожидаемым DENY.

### GitLab CE 18.11.12: actual approval eligibility

Provider `gitlab-ce-18.11.12` активируется только после свежего API `/version` с `enterprise=false`, версией `18.11.12` и точной известной revision `592c6ce238b` (либо её полным SHA). Entity `user_can_approve` и CE ApprovalService используют один upstream predicate. Поэтому effective eligibility проверяется через API фактического actor; EE endpoints не опрашиваются и обозначаются `not_applicable_ce`, а не «настройки разрешают». Source: [CE Approvable exact revision](https://gitlab.com/gitlab-org/gitlab-foss/-/blob/592c6ce238b6ade2469aaf1bb7e6adb9921aba95/app/models/concerns/approvable.rb).

Signed policy, scope, state, actor и SHA gates остаются обязательными. Неизвестные CE version/revision, недоказанная edition, неполный/ложный eligibility блокируют запись. Для EE используются настоящие settings/rules. Ошибки endpoints различаются как `authentication_failed` (401), `authorization_failed` (403), `not_found_unknown_cause` (404) и `unavailable_unknown_cause`; 404 не определяет edition. `approved` не доказывает approval фактического пользователя: подтверждается его ID в `approved_by` и согласованное `user_has_approved`.
