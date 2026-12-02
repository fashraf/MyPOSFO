/**
 * Which business (client) this device is signed in to.
 *
 * Every client signs in at the same address. The server finds the client from the email or mobile at sign-in and
 * answers with an X-Client header; from then on every request carries it, so it reaches that client's data. The
 * server still refuses a token from one client used with another, so this is routing, not security.
 */
const KEY = 'pos.clientCode';
const SIGN_IN_PATHS = ['/api/auth/login', '/api/auth/forgot-password', '/api/auth/passkey', '/api/auth/register'];

export function clientCode(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

/** Headers to add to a request (none for sign-in, which finds the client by itself). */
export function clientHeaders(path: string): Record<string, string> {
  if (SIGN_IN_PATHS.some((p) => path.startsWith(p))) return {};
  const code = clientCode();
  return code ? { 'X-Client': code } : {};
}

/** Remember the client the server picked at sign-in (other answers do not change it). */
export function rememberClient(path: string, response: Response): void {
  if (!SIGN_IN_PATHS.some((p) => path.startsWith(p))) return;
  const code = response.headers.get('X-Client');
  if (!code) return;
  try { localStorage.setItem(KEY, code); } catch { /* storage blocked */ }
}
