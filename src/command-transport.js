// Local DSH serves HTTP/1.1. Leave connections available for receipts,
// source reads and the rest of the app even with many inline cards.
const POLL_SLOTS = 3
const queue = []
let active = 0

// Reads expire after 5s. Leave room for another round trip on a lost response.
const TRANSPORT_TIMEOUT = 2000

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

  if (active < POLL_SLOTS) active++
  else await new Promise(resolve => queue.push(resolve))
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
