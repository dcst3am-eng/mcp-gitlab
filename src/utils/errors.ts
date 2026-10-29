export type Result<T, E = AppError> = { ok: true; value: T } | { ok: false; error: E };

export interface AppError {
  code: string;
  message: string;
  context?: Record<string, unknown>;
}

export const createError = (
  code: string,
  message: string,
  context?: Record<string, unknown>,
): AppError => ({
  code,
  message,
  context,
});

export const success = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const failure = <E>(error: E): Result<never, E> => ({ ok: false, error });

/**
 * Our tool result type uses a narrow text-only content type for simplicity,
 * while the index signature `[key: string]: unknown` is required to satisfy
 * the MCP SDK's JSON-RPC Result base type (CallToolResult).
 * TextContent[] is structurally assignable to CallToolResult.content, so the
 * SDK accepts this type without widening to the full ImageContent/AudioContent union.
 */
export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpErrorResponse extends McpToolResult {
  isError: true;
}

export const toMcpError = (error: AppError | unknown): McpErrorResponse => {
  const message =
    error && typeof error === 'object' && 'message' in error
      ? (error as { message: string }).message
      : String(error);

  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
  };
};
