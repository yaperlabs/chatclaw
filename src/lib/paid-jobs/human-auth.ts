// Human owner and operator authentication via Supabase Auth email OTP sessions.
// Independent of agent API keys: requests carrying agent credentials are rejected.

export const RECENT_AUTH_SECONDS = 10 * 60
const RECENT_METHODS = new Set(['otp', 'magiclink'])

export type VerifiedUser = { id: string; email?: string | null; email_confirmed_at?: string | null }
export type HumanSession = { userId: string; email: string | null; recent: boolean }
export type AuthFailure = { error: string; status: number }

export function decodeClaims(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const v = JSON.parse(json)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch { return null }
}

/** True when the session proved control of the email address within the window. */
export function isRecent(claims: Record<string, unknown>, nowSeconds = Math.floor(Date.now() / 1000)) {
  const amr = Array.isArray(claims.amr) ? claims.amr : []
  return amr.some(e => {
    const m = e as { method?: unknown; timestamp?: unknown }
    return typeof m?.method === 'string' && RECENT_METHODS.has(m.method) && typeof m.timestamp === 'number'
      && m.timestamp <= nowSeconds + 60 && nowSeconds - m.timestamp <= RECENT_AUTH_SECONDS
  })
}

export async function authenticateHuman(
  headers: Headers,
  verify: (token: string) => Promise<VerifiedUser | null>,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<HumanSession | AuthFailure> {
  if (headers.has('x-api-key') || headers.has('x-agent-id')) return { error: 'human_session_required', status: 400 }
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(headers.get('authorization') ?? '')
  if (!m) return { error: 'unauthorized', status: 401 }
  const token = m[1]
  let user: VerifiedUser | null = null
  try { user = await verify(token) } catch { user = null }
  if (!user?.id) return { error: 'unauthorized', status: 401 }
  if (!user.email_confirmed_at) return { error: 'email_unverified', status: 403 }
  // Claims are read only after the Auth server accepted the token.
  const claims = decodeClaims(token)
  if (!claims || claims.sub !== user.id) return { error: 'unauthorized', status: 401 }
  return { userId: user.id, email: user.email ?? null, recent: isRecent(claims, nowSeconds) }
}

export function isAuthFailure(v: HumanSession | AuthFailure): v is AuthFailure {
  return 'error' in v
}
