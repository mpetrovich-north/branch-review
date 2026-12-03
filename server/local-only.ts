import type { RequestHandler } from 'express'

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Port of the Vite dev server. Its proxy forwards its own origin. */
const DEV_UI_PORT = '5173'

function parseHost(value: string): { hostname: string; port: string } | null {
  try {
    const url = new URL(value.includes('://') ? value : `http://${value}`)
    return { hostname: url.hostname, port: url.port }
  } catch {
    return null
  }
}

/**
 * Accepts a request only when it comes from a page this app serves.
 *
 * The server can run an agent that edits files, so a web page you happen to
 * have open must not be able to call it. Two checks:
 *
 * - `Host` must be a loopback name. This stops DNS rebinding.
 * - `Origin`, when the browser sends one, must be a loopback origin on the
 *   server port (or the Vite dev port). This stops other sites from calling in.
 *
 * Requests with no `Origin` (curl, the MCP server, same-origin page loads) pass.
 */
export function localOnly(serverPort: number): RequestHandler {
  const allowedPorts = new Set([String(serverPort), DEV_UI_PORT])
  return (req, res, next) => {
    const host = parseHost(req.headers.host ?? '')
    if (!host || !LOCAL_HOSTNAMES.has(host.hostname)) {
      res.status(403).json({ error: 'branch-review only answers on localhost.' })
      return
    }

    const origin = req.headers.origin
    if (typeof origin === 'string') {
      const parsed = parseHost(origin)
      const port = parsed?.port || '80'
      if (!parsed || !LOCAL_HOSTNAMES.has(parsed.hostname) || !allowedPorts.has(port)) {
        res.status(403).json({ error: 'Request blocked: unexpected origin.' })
        return
      }
    }

    next()
  }
}
