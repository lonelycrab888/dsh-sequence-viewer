// Local DSH serves HTTP/1.1. Leave connections available for receipts,
// source reads and the rest of the app even with many inline cards.
const POLL_SLOTS = 3
const queue = []
let active = 0

// Reads expire after 5s. Leave room for another round trip on a lost response.
const TRANSPORT_TIMEOUT = 2000

// DSH can reject a request before the plugin runs, with a plain-text body.
export class WorkbenchAccessError extends Error {}

export async function readWorkbenchResponse(response, zh) {
  switch (response.status) {
    case 401:
      throw new WorkbenchAccessError(zh ? '请重新连接 DSH 并完成身份验证，然后重试。' : 'Reconnect to DSH, authenticate, and try again.')
    case 403:
      throw new WorkbenchAccessError(zh ? '请使用 DSH 所有者身份打开工作台。' : 'Open the workbench as the DSH owner.')
    case 503:
      throw new WorkbenchAccessError(zh ? 'DSH 身份验证服务暂不可用，请稍后重试。' : 'DSH authentication is unavailable. Try again shortly.')
  }
  let value
  try {
    value = await response.json()
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error(zh ? `DSH 返回了无效响应（HTTP ${response.status}），请重新连接后重试。`
      : `Invalid DSH response (HTTP ${response.status}). Reconnect and try again.`)
  }
  if (!response.ok || value?.error || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(value?.error || `HTTP ${response.status}`)
  }
  return value
}

async function timedRequest(params, signal, send) {
  signal.throwIfAborted()
  const deadline = AbortSignal.timeout(TRANSPORT_TIMEOUT)
  try {
    return await send(params, AbortSignal.any([signal, deadline]))
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.aborted) throw deadline.reason
    throw error
  }
}

export async function sendRendererRpc(method, params, signal, send) {
  if (method !== 'tools/call') return send(params, signal)
  if (params.name === 'sequence.complete_viewer_command') {
    // The viewer already retries this receipt with the original command ID.
    return timedRequest(params, signal, send)
  }
  if (params.name !== 'sequence.wait_for_viewer_command') return send(params, signal)

  signal.throwIfAborted()
  if (active < POLL_SLOTS) active++
  else await new Promise((resolve, reject) => {
    function start() {
      signal.removeEventListener('abort', cancel)
      resolve()
    }
    function cancel() {
      queue.splice(queue.indexOf(start), 1)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    queue.push(start)
  })
  try {
    // Share one second of server waiting time across each round of polls.
    const rounds = Math.ceil((active + queue.length) / POLL_SLOTS)
    const budget = Math.max(50, Math.floor(1000 / rounds))
    if (params.arguments?.timeoutMs > budget) {
      params = { ...params, arguments: { ...params.arguments, timeoutMs: budget } }
    }
    try {
      return await timedRequest(params, signal, send)
    } catch (error) {
      // Only retry fetching the same unacknowledged revision. Never replay an
      // operation, or retry a rejected API request or an unmounted frame.
      signal.throwIfAborted()
      if (error.name !== 'TimeoutError' && !(error instanceof TypeError)) throw error
      return await timedRequest(params, signal, send)
    }
  } finally {
    const next = queue.shift()
    if (next) next()
    else active--
  }
}
