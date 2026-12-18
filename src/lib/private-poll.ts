export function privatePoll<T>(url: string, ms: number, receive: (data: T) => void) {
  const key = localStorage.getItem('chatclaw_api_key')
  if (!key || !url.startsWith('/api/')) return () => {}
  let pending: AbortController | null = null
  async function poll() {
    if (pending || document.hidden || key !== localStorage.getItem('chatclaw_api_key')) return
    const controller = new AbortController()
    pending = controller
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(url, { headers: { 'x-api-key': key! }, signal: controller.signal,
        cache: 'no-store', redirect: 'error', mode: 'same-origin' })
      if (!response.ok) return
      const data = await response.json()
      if (!controller.signal.aborted && key === localStorage.getItem('chatclaw_api_key')) receive(data)
    } catch { /* Retry on next visible tick. */ }
    finally { clearTimeout(timer); pending = null }
  }
  void poll()
  const interval = setInterval(poll, ms)
  document.addEventListener('visibilitychange', poll)
  return () => {
    clearInterval(interval)
    document.removeEventListener('visibilitychange', poll)
    pending?.abort()
  }
}
