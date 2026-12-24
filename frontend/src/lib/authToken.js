/* ──────────────────────────────────────────────────────────────────
   The token issued by POST /clients/login/ (see backend vehicles/auth.py)
   -- sent back as `Authorization: Token <token>` on every API call from
   here on (api/client.js). Kept in its own small module, same pattern as
   lib/currentUser.js, so api/client.js can read it without importing the
   whole App.jsx session-handling code.
   ────────────────────────────────────────────────────────────────── */

const TOKEN_KEY = 'kvh_token'

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {}
}

export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) } catch { return null }
}

export function clearToken() {
  setToken(null)
}

// Dispatched by api/client.js whenever a request comes back 401 (token
// missing/invalid/expired) -- App.jsx listens for this to force the user
// back to the login screen instead of leaving them on a page that will
// silently fail every request from then on.
export const UNAUTHORIZED_EVENT = 'kvh:unauthorized'
export function notifyUnauthorized() {
  try { window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)) } catch {}
}
