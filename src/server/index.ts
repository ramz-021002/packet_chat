import { routeAgentRequest } from 'agents'
import { z } from 'zod'
import { LIMIT_MESSAGES, visitorFrom } from './limits'

export { PacketAgent } from './agent'
export { UsageLimiter } from './usageLimiter'

const sessionName = z.uuid()

/**
 * Runs in the Worker before a request can reach a session. The router matches every
 * Durable Object binding, so this also keeps the usage limiter off the internet.
 */
async function checkAccess(
  request: Request,
  env: Env,
  route: { className: string; name: string },
): Promise<Response | undefined> {
  if (route.className !== 'PacketAgent' || !sessionName.safeParse(route.name).success) {
    return refuse(404, 'Not found')
  }

  const url = new URL(request.url)
  const base = `/agents/packet-agent/${route.name}`
  const origin = request.headers.get('Origin')
  const isWebSocket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'

  if (isWebSocket) {
    if (url.pathname !== base) return refuse(404, 'Not found')
    // Browsers always send Origin on a WebSocket, and scripts on a page cannot change it.
    if (origin !== url.origin) return refuse(403, 'Forbidden')
  } else {
    if (request.method !== 'GET' || url.pathname !== `${base}/get-messages`) return refuse(404, 'Not found')
    // Browsers leave Origin out of same-origin GET requests, but say where the request came from.
    const site = request.headers.get('Sec-Fetch-Site')
    if ((origin && origin !== url.origin) || (site && site !== 'same-origin')) return refuse(403, 'Forbidden')
  }

  const { success } = await env.CONNECT_LIMITER.limit({ key: visitorFrom(request.headers) })
  if (!success) return refuse(429, 'Too many requests')
  const admission = await env.UsageLimiter.getByName('global').admit(visitorFrom(request.headers), route.name)
  if (!admission.ok) return refuse(429, LIMIT_MESSAGES[admission.scope])
}

function refuse(status: number, message: string): Response {
  return new Response(message, { status })
}

export default {
  async fetch(request, env): Promise<Response> {
    const check = (req: Request, route: { className: string; name: string }) => checkAccess(req, env, route)
    const response =
      (await routeAgentRequest(request, env, { onBeforeConnect: check, onBeforeRequest: check })) ??
      refuse(404, 'Not found')
    if (response.webSocket) return response

    const secured = new Response(response.body, response)
    secured.headers.set('Cache-Control', 'no-store')
    secured.headers.set('X-Content-Type-Options', 'nosniff')
    secured.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    return secured
  },
} satisfies ExportedHandler<Env>
