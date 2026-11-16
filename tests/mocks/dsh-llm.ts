/**
 * Test stand-in for `@deepseek-ai/dsh-llm`.
 *
 * The published dsh runtime provides this package to Host plugins; the repository
 * does not install it, so tests alias the import here. Only the surface used by
 * the workflow host is implemented, with the same user-message shape the real
 * `createUserMessage` helper produces (role, content and source).
 */
export interface MockUserMessage {
  role: 'user';
  id: string;
  content: unknown;
  source: unknown;
}

let sequence = 0;

export function createUserMessage(input: { content?: unknown; source?: unknown; [key: string]: unknown } = {}): MockUserMessage {
  sequence += 1;
  return {
    ...input,
    role: 'user',
    id: `mock-user-message-${sequence}`,
    content: input.content ?? [],
    source: input.source ?? { kind: 'user' },
  };
}

export function isContextWindowExceededError(_error: unknown): boolean {
  return false;
}

export function isQuotaExceededError(_error: unknown): boolean {
  return false;
}
