// Pure request logic for the dev-only /__triage/tricks endpoint. No I/O: the Vite plugin
// reads the file, calls this, and writes `write` (if any) atomically.
import { setStatus, STATUSES, type Status } from './tricks-md';

export const TRICKS_ROUTE = '/__triage/tricks';

export interface HandlerResult {
  status: number;
  contentType: string;
  body: string;
  /** New file contents to persist; only set for a valid POST. */
  write?: string;
}

const json = (status: number, value: unknown): HandlerResult => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(value),
});

export function handleTricksRequest(
  method: string,
  rawBody: string,
  current: string,
): HandlerResult {
  if (method === 'GET')
    return {
      status: 200,
      contentType: 'text/markdown; charset=utf-8',
      body: current,
    };
  if (method !== 'POST') return json(405, { error: 'method not allowed' });

  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return json(400, { error: 'invalid JSON' });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data))
    return json(400, { error: 'body must be an object' });
  const { id, status } = data as Record<string, unknown>;
  if (typeof id !== 'string' || id === '')
    return json(400, { error: 'id must be a non-empty string' });
  if (status !== null && !STATUSES.includes(status as Status))
    return json(400, { error: 'status must be known, new, skip or null' });
  try {
    const write = setStatus(current, id, status as Status | null);
    return { ...json(200, { ok: true, id, status }), write };
  } catch {
    return json(404, { error: 'unknown id' });
  }
}
