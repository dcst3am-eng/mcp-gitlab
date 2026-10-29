/**
 * Maximum characters returned to an LLM context per tool response.
 * ~200k chars ≈ 50k tokens — enough for large MR lists while preventing context overflow.
 */
const MAX_RESPONSE_CHARS = 200_000;

/**
 * Truncates a stringified payload so it fits safely inside the LLM context window.
 * Appends a human-readable notice when truncation occurs.
 */
export function truncateForLlm(text: string, maxChars = MAX_RESPONSE_CHARS): string {
  if (text.length <= maxChars) return text;

  const truncated = text.slice(0, maxChars);
  return (
    `${truncated}\n\n` +
    `[...Response truncated: total ${text.length.toLocaleString()} chars, ` +
    `showing first ${maxChars.toLocaleString()}. ` +
    `Consider filtering by state/author/label to reduce result size.]`
  );
}
