import pino from 'pino';
import { AsyncLocalStorage } from 'node:async_hooks';

export const storage = new AsyncLocalStorage<{ correlationId: string }>();

const logger = pino(
  {
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'gitlab-mcp-server' },
    formatters: {
      level: (label) => {
        return { level: label.toUpperCase() };
      },
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  },
  pino.destination(2),
); // Вывод в stderr (2), чтобы не мешать MCP протоколу в stdout

export const getLogger = (): pino.Logger => {
  const context = storage.getStore();
  if (context?.correlationId) {
    return logger.child({ correlationId: context.correlationId });
  }
  return logger;
};

export const log = {
  info: (msg: string, payload?: object): void => getLogger().info(payload || {}, msg),
  error: (msg: string, error?: unknown, payload?: object): void =>
    getLogger().error(
      {
        ...payload,
        error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
      },
      msg,
    ),
  warn: (msg: string, payload?: object): void => getLogger().warn(payload || {}, msg),
  debug: (msg: string, payload?: object): void => getLogger().debug(payload || {}, msg),
};
