/**
 * Guard for every `audioWorklet.addModule` call site.
 *
 * `AudioContext.audioWorklet` only exists in a secure context (https://, or http://localhost
 * and 127.0.0.1). Opening the dev server from another machine by its LAN IP over plain http
 * leaves it undefined, and the first `ctx.audioWorklet.addModule(...)` then dies with the
 * unhelpful "Cannot read properties of undefined (reading 'addModule')". Call
 * `ensureWorkletSupport(ctx)` first to get a readable, actionable error instead.
 */

interface PageEnv {
  isSecureContext?: boolean;
  location?: { origin?: string };
}

const pageEnv = (): PageEnv => globalThis as PageEnv;

export function insecureContextMessage(origin: string | undefined): string {
  return `Audio demos need a secure page (https:// or localhost). You opened ${origin ?? 'this page'}. Use \`npm run dev:lan\` and open the https:// address, or open http://localhost:4321 on this machine.`;
}

/** Thrown when Web Audio worklets are unavailable, normally because the page is not a secure context. */
export class InsecureContextError extends Error {
  readonly origin: string | undefined;
  constructor(origin?: string) {
    super(insecureContextMessage(origin));
    this.name = 'InsecureContextError';
    this.origin = origin;
  }
}

/** Fails fast on a page that is known to be insecure, before any AudioContext exists. */
export function ensureSecurePage(): void {
  const env = pageEnv();
  // Only an explicit `false` counts: node and test mocks leave isSecureContext undefined.
  if (env.isSecureContext === false)
    throw new InsecureContextError(env.location?.origin);
}

/**
 * Throws InsecureContextError unless `ctx.audioWorklet` can be used. The `audioWorklet`
 * property is the authoritative check; `isSecureContext === false` catches the same
 * situation even if a host fakes the property.
 */
export function ensureWorkletSupport(ctx: { audioWorklet?: unknown }): void {
  ensureSecurePage();
  if (ctx?.audioWorklet == null)
    throw new InsecureContextError(pageEnv().location?.origin);
}
