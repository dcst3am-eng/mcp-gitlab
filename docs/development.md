# Руководство разработчика — GitLab MCP Server

---

## Содержание

1. [Требования](#требования)
2. [Запуск dev-окружения](#запуск-dev-окружения)
3. [Команды разработки](#команды-разработки)
4. [Структура проекта](#структура-проекта)
5. [Добавление нового инструмента (OCP)](#добавление-нового-инструмента-ocp)
6. [TypeScript-конвенции](#typescript-конвенции)
7. [Тестирование](#тестирование)

---

## Требования

| Компонент        | Версия        | Обязательно |
| ---------------- | ------------- | ----------- |
| Docker           | ≥ 24.0        | ✅          |
| Docker Compose   | ≥ v2.20       | ✅          |
| Node.js (хост)   | —             | ❌          |

> **⛔ Запрещено** запускать команды (`npm install`, `npm test`, `npm run lint` и т.д.)
> напрямую на хосте. Всё выполняется **внутри Docker-контейнера** — это гарантирует
> одинаковое окружение для всех разработчиков и CI/CD.

---

## Запуск dev-окружения

Сервис `gitlab-mcp-bash` в `docker-compose.yml` — это канонический dev-shell.
Он собирает stage `builder` из `Dockerfile`, монтирует репозиторий как volume
(изменения в файлах отражаются мгновенно) и хранит `node_modules` в именованном
Docker volume (не нужно переустанавливать зависимости при каждом старте).

### Открыть интерактивный shell

```bash
docker compose --profile dev run --rm gitlab-mcp-bash
```

После этого все команды выполняются **внутри контейнера**.

### Пересборка dev-образа

Нужна при изменении `package.json`, `Dockerfile` или системных зависимостей:

```bash
docker compose --profile dev build gitlab-mcp-bash
```

### Одноразовое выполнение команды

```bash
docker compose --profile dev run --rm gitlab-mcp-bash npm test
```

---

## Команды разработки

> Все команды выполняются внутри контейнера (см. [Запуск dev-окружения](#запуск-dev-окружения)).

| Команда                    | Описание                                              |
| -------------------------- | ----------------------------------------------------- |
| `npm install`              | Установить / синхронизировать зависимости             |
| `npm run dev`              | Dev-сервер с hot reload (tsx watch)                   |
| `npm test`                 | Запустить все тесты (однократно)                      |
| `npm run test:watch`       | Тесты в watch-режиме (при разработке)                 |
| `npm run test:coverage`    | Тесты с отчётом покрытия кода                         |
| `npm run typecheck`        | Проверка TypeScript без сборки                        |
| `npm run lint`             | Линтинг (0 warnings policy)                           |
| `npm run lint:fix`         | Линтинг с автоисправлением                            |
| `npm run format`           | Форматирование всех файлов через Prettier             |
| `npm run format:check`     | Проверка форматирования без записи                    |
| `npm run build`            | Компиляция TypeScript → `dist/`                       |

### Docker production образ (запускать на хосте)

```bash
# Сборка
docker build -t gitlab-mr-review-mcp .

# Запуск
docker run --rm -p 3000:3000 gitlab-mr-review-mcp

# Через Compose
docker compose up
```

---

## Структура проекта

```
GitLab MCP Server
│
├── src/
│   ├── server.ts                   # Точка входа: registerTools(), HTTP + Stdio транспорт
│   │
│   ├── tools/                      # Один файл = один MCP-инструмент (принцип OCP)
│   │   ├── list_open_mrs.ts        # Список MR с фильтрацией по статусу
│   │   ├── get_mr_details.ts       # Детали конкретного MR
│   │   ├── get_mr_diff.ts          # Unified diff с 3-уровневым fallback
│   │   ├── get_source_file.ts      # Содержимое файла из репозитория
│   │   ├── post_review_comment.ts  # Публикация комментария (мутирующий)
│   │   ├── create_mr_draft_comment.ts # Черновой комментарий (мутирующий)
│   │   ├── get_mr_notes.ts         # Комментарии и дискуссии MR
│   │   ├── approve_mr.ts           # Approve MR (мутирующий)
│   │   ├── search_mrs.ts           # Поиск MR по фильтрам
│   │   ├── get_mrs_by_issue.ts     # MR, связанные с Issue
│   │   └── __tests__/              # Unit-тесты инструментов
│   │
│   ├── gitlab/
│   │   ├── client.ts               # GitLabClient: rate limit, timeout, pagination, retry
│   │   ├── types.ts                # Типизированные ответы GitLab API
│   │   └── __tests__/
│   │       └── client.test.ts
│   │
│   └── utils/
│       ├── errors.ts               # Result<T,E>, McpToolResult, toMcpError()
│       ├── logger.ts               # pino + AsyncLocalStorage (correlationId)
│       └── response.ts             # truncateForLlm() — защита контекстного окна LLM
│
├── docs/
│   ├── tools.md                    # Справочник инструментов
│   ├── perplexity.md               # Интеграция с AI-клиентами
│   ├── deployment.md               # Развёртывание (Docker Compose, Swarm, Node.js)
│   ├── development.md              # Этот файл — руководство разработчика
│   └── debugging.md                # Отладка: логи, коды ошибок, типичные проблемы
│
├── .secrets/                       # Секреты (в .gitignore!)
│   ├── gitlab_token                # GitLab PAT (scopes: api, read_repository)
│   └── mcp_auth_token              # Bearer-токен для HTTP-режима
│
├── Dockerfile                      # Multi-stage build, non-root user mcp:1001
├── Dockerfile.bundle               # Bundled вариант образа
├── docker-compose.yml              # Production + dev (profile: dev) сервисы
├── eslint.config.js                # ESLint 9 Flat Config + typescript-eslint strict
├── .prettierrc.json                # Prettier config (printWidth 100, singleQuote)
├── package.json                    # "type": "module", scripts, dependencies
├── tsconfig.json                   # strict + noUncheckedIndexedAccess + noUnusedLocals
├── vitest.config.ts                # Vitest конфиг с coverage thresholds
├── AGENTS.md                       # Source of truth для AI-агентов (English)
├── CHANGELOG.md                    # История изменений (Keep a Changelog)
└── README.md                       # Главная страница проекта (русский)
```

---

## Добавление нового инструмента (OCP)

Принцип открытости/закрытости: добавление инструмента не требует изменения существующего кода инструментов — только новый файл + одна строка в `registerTools()`.

### Шаг 1. Создайте файл инструмента

```
src/tools/my_new_tool.ts
```

Минимальный шаблон:

```typescript
import { z } from 'zod';
import type { GitLabClient } from '../gitlab/client.js';
import type { McpToolResult } from '../utils/errors.js';
import { toMcpError } from '../utils/errors.js';
import { truncateForLlm } from '../utils/response.js';
import { log } from '../utils/logger.js';

// Zod-схема с .describe() для каждого поля — LLM читает эти описания
export const myNewToolSchema = z.object({
  projectId: z
    .string()
    .describe('The ID or URL-encoded path of the project (e.g., "namespace/project").'),
  // ... остальные параметры
});

type MyNewToolInput = z.infer<typeof myNewToolSchema>;

export async function myNewTool(
  client: GitLabClient,
  input: MyNewToolInput,
): Promise<McpToolResult> {
  log.info('myNewTool called', { projectId: input.projectId });

  const result = await client.someMethod(input.projectId);

  if (!result.ok) {
    return toMcpError(result.error);
  }

  return {
    content: [{ type: 'text', text: truncateForLlm(JSON.stringify(result.value, null, 2)) }],
  };
}
```

### Шаг 2. Напишите тесты

```
src/tools/__tests__/my_new_tool.test.ts
```

Обязательные кейсы (см. [Тестирование](#тестирование)).

### Шаг 3. Зарегистрируйте инструмент

В `src/server.ts`, в функции `registerTools()`, добавьте **одну строку**:

```typescript
// src/server.ts
import { myNewTool, myNewToolSchema } from './tools/my_new_tool.js';

function registerTools(mcpServer: McpServer, gitlabClient: GitLabClient): void {
  // ...existing registrations...
  mcpServer.tool(
    'my_new_tool',
    'Short description for LLM — what does this tool do.',
    myNewToolSchema.shape,
    (args) => myNewTool(gitlabClient, args),
  );
}
```

### Шаг 4. Обновите документацию

Добавьте новый инструмент в [`docs/tools.md`](tools.md):
- Назначение (одна фраза)
- Таблицу параметров
- Что возвращает
- Типичный сценарий использования

---

## TypeScript-конвенции

### Запрещено

| ❌ Запрещено                           | ✅ Правильно                                         |
| -------------------------------------- | --------------------------------------------------- |
| `any`                                  | `unknown` + type narrowing или explicit generic     |
| `as Type` без валидации               | Zod `parse()` или `safeParse()`                     |
| Тихий `catch (_e) {}`                 | Логировать и возвращать `failure(createError(...))`  |
| `console.log()`                        | `log.info()` / `log.error()` из `utils/logger.ts`   |
| `JSON.parse()` без обработки ошибки   | try/catch + return `failure()`                      |
| Хардкод конфигурации                   | Переменные окружения + secrets                      |

### Паттерн Result<T, E>

```typescript
// Возвращать из клиентских методов:
return success(data);      // { ok: true, value: data }
return failure(createError('GITLAB_API_ERROR', 'Not found', { status: 404 }));

// Использовать в инструментах:
const result = await client.getMr(projectId, mrIid);
if (!result.ok) return toMcpError(result.error);
// result.value — безопасен, TypeScript сужает тип
```

### Zod-схемы

```typescript
// Каждое поле должно иметь .describe() — LLM читает эти описания
export const schema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project.'),
  mrIid: z.number().int().positive().describe('The internal ID (IID) of the merge request.'),
  // Опциональные с default:
  state: z.enum(['opened', 'closed', 'merged', 'all']).default('opened')
    .describe('Filter by MR state.'),
});
```

### ES Modules

```typescript
// Всегда .js расширение в imports (NodeNext module resolution)
import { GitLabClient } from '../gitlab/client.js';
import type { McpToolResult } from '../utils/errors.js';
```

---

## Тестирование

### Запуск

```bash
# Все тесты
npm test

# Watch-режим
npm run test:watch

# С отчётом покрытия
npm run test:coverage
```

### Пороги покрытия

| Метрика      | Минимум |
| ------------ | ------- |
| Branches     | 80%     |
| Functions    | 85%     |
| Lines        | 80%     |

### Структура теста (паттерн `makeClient`)

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { myNewTool } from '../my_new_tool.js';
import { success, failure, createError } from '../../utils/errors.js';

// Автоматически мокируем все методы GitLabClient
vi.mock('../../gitlab/client.js');

describe('my_new_tool', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    // Typed mock — не any
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return data on success', async () => {
    vi.mocked(mockClient.someMethod).mockResolvedValue(success({ id: 1 }));

    const result = await myNewTool(mockClient, { projectId: 'ns/proj' });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('"id": 1');
  });

  it('should return error on GITLAB_API_ERROR', async () => {
    vi.mocked(mockClient.someMethod).mockResolvedValue(
      failure(createError('GITLAB_API_ERROR', 'Not found', { status: 404 })),
    );

    const result = await myNewTool(mockClient, { projectId: 'ns/proj' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Not found');
  });

  it('should handle GITLAB_TIMEOUT_ERROR', async () => {
    vi.mocked(mockClient.someMethod).mockResolvedValue(
      failure(createError('GITLAB_TIMEOUT_ERROR', 'Request timed out after 30s')),
    );

    const result = await myNewTool(mockClient, { projectId: 'ns/proj' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('timed out');
  });

  it('should handle GITLAB_NETWORK_ERROR', async () => {
    vi.mocked(mockClient.someMethod).mockResolvedValue(
      failure(createError('GITLAB_NETWORK_ERROR', 'Connection refused')),
    );

    const result = await myNewTool(mockClient, { projectId: 'ns/proj' });

    expect(result.isError).toBe(true);
  });
});
```

### Обязательные тест-кейсы для каждого инструмента

1. Успешный ответ — данные присутствуют в `content[0]!.text`
2. `GITLAB_API_ERROR` (404 или иной) — `isError: true`
3. `GITLAB_TIMEOUT_ERROR` — `isError: true`, сообщение о таймауте
4. `GITLAB_NETWORK_ERROR` — `isError: true`
5. **Мутирующие инструменты** (`post_review_comment`, `create_mr_draft_comment`, `approve_mr`): вызов без `confirm: true` → `isError: true`, API-метод клиента **не вызывался**

### Правила мокирования

- Используйте `vi.mocked()` — никогда `as any`
- Переменная `mockClient: GitLabClient` — типизирована явно
- `content[0]!.text` — non-null assertion (`!`) допустим в тестах (требование `noUncheckedIndexedAccess`)
- `vi.clearAllMocks()` в `beforeEach` — сброс состояния между тестами
