import { DATA_SOURCE } from '@/config/env';
import { HttpError } from '@/services/http';

/**
 * What a person signing in may see when something fails. The server's own answers for things they can fix
 * (wrong password, no such account, code expired: 4xx) are shown; anything else (server faults, network errors,
 * internal details) becomes one generic line. The real reason stays in the server logs and in Ayn.
 */
export function friendlyError(error: unknown, generic: string): string {
  if (error instanceof HttpError) return error.status >= 400 && error.status < 500 && error.message ? error.message : generic;
  if (DATA_SOURCE === 'mock') return (error as { message?: string })?.message || generic;
  return generic;
}
