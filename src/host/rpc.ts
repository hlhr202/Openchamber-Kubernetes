import { z } from 'zod';
import { BoundaryError, errorCodes } from '../shared/errors.ts';
import type { TreeTransport } from './tree-source.ts';

const failureSchema = z.object({ error: z.object({ code: z.enum(errorCodes) }) });

export async function postJson<T>(
  transport: TreeTransport,
  path: string,
  payload: unknown,
  parse: (value: unknown) => { success: true; data: T } | { success: false },
): Promise<T> {
  const response = await transport({ method: 'POST', path, body: JSON.stringify(payload) });
  let value: unknown;
  try { value = JSON.parse(response.body) as unknown; } catch { throw new BoundaryError('STATE_UNAVAILABLE'); }
  if (response.status !== 200) {
    const err = failureSchema.safeParse(value);
    throw new BoundaryError(err.success ? err.data.error.code : 'STATE_UNAVAILABLE');
  }
  const parsed = parse(value);
  if (!parsed.success) throw new BoundaryError('STATE_UNAVAILABLE');
  return parsed.data;
}
