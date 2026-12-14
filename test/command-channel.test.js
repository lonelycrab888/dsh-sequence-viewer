import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { sendRendererRpc } from '../src/command-transport.js'
import { apply } from '../src/index.js'

const POLL = 'sequence.wait_for_viewer_command'
const COMPLETE = 'sequence.complete_viewer_command'

// Run the installed renderer's command loop up to dispatch. No timer is
// available to this iframe, so an empty reply must lead directly to a new poll.
async function rendererPoll() {
  const bundle = gunzipSync(await readFile(new URL('../lib/sequence-viewer/views/app.js.gz', import.meta.url))).toString()
  const start = bundle.indexOf('let r=new AbortController;A=r;let i=await n.callServerTool({arguments:{afterRevision:')
  const end = bundle.indexOf('if(o.action===`dsh_flush_checkpoint`)', start)
  assert.ok(start >= 0 && end > start)
  return runInNewContext(`(async (n,t,a) => {
    let A, e = 1, k = 1
    for (;;) { ${bundle.slice(start, end)} return o }
  })`, { AbortController, tne: POLL, Che: { parse: x => x }, _9: () => assert.fail('renderer timer used') })
}

async function workbench(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-sequence-channel-')))
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'state')
  const agent = { id: 'command-test', session: { header: { cwd: root } } }
  const tools = new Map()
  let api, dispose
  t.after(async () => {
    dispose?.()
    if (home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = home
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(join(root, 'example.fa'), '>fixture\nACGT\n')
  apply({
    inject() {},
    effect: fn => { dispose = fn() },
    tools: { register: tool => tools.set(tool.name, tool) },
    agents: new Map([[agent.id, agent]]),
    workspaceFiles: { stat: async () => ({ version: 'v1' }) },
    connection: { requestRejection() {} },
    webServer: { register: route => { if (route.handler) api = route.handler; return () => {} } },
  })
  const call = args => tools.get('sequence_workbench').execute(args, { agent })
  const opened = await tools.get('sequence_open').execute({ path: 'example.fa', placement: 'sidebar' }, { agent })
  assert.equal(opened.ok, true, opened.summary)
  const { viewerId } = opened.data
  async function post(action, details = {}) {
    const body = JSON.stringify({ owner: agent.id, viewerId, action, ...details })
    const req = Readable.from([Buffer.from(body)])
    req.method = 'POST'
    req.headers = { 'content-type': 'application/json' }
    const res = new EventEmitter()
    let result
    res.writeHead = status => { res.status = status }
    res.end = text => { result = JSON.parse(text) }
    await api(req, res)
    assert.equal(res.status, 200, result?.error)
    return result
  }
  const setup = await post('setup')
  const sessionId = setup.viewerSessionId
  async function rpc(name, args) {
    const params = { name, arguments: { sessionId, ...args } }
    const { result } = await post('rpc', { method: 'tools/call', params })
    assert.ok(!result.isError, result.content?.[0]?.text)
    return result.structuredContent
  }
  const resourceUri = setup.result._meta['openai/viewerFile'].primaryFile.uri
  return {
    sessionId, rpc, post,
    mount: () => rpc('sequence.update_viewer_lifecycle', { resourceUri, status: 'loading' }),
    model: action => call({ action, viewerId }),
  }
}

test('an idle sidebar answers wait → context → status without a renderer timer', { timeout: 8000 }, async t => {
  const { sessionId, rpc, mount, model } = await workbench(t)
  await mount()
  const poll = await rendererPoll()
  let count = 0
  const pending = poll({
    async callServerTool({ name, arguments: args }) {
      assert.equal(name, POLL)
      assert.equal(args.sessionId, sessionId)
      assert.equal(args.afterRevision, 0)
      assert.ok(args.timeoutMs > 0 && args.timeoutMs < 2000)
      assert.ok(++count <= 2)
      if (count === 1) return { structuredContent: { command: null } }
      return { structuredContent: await rpc(name, args) }
    },
  }, sessionId, 0)
  const ready = await Promise.race([model('wait'), pending])
  assert.equal(ready.data?.viewerReady, true)
  const context = model('context')
  const command = await pending
  assert.equal(command.action, 'get_context')
  const receipt = { commandId: command.commandId, applied: true, message: 'live',
    state: { context: { status: 'ready', sessionId, revision: 'live-revision' } } }
  assert.equal((await rpc(COMPLETE, receipt)).completed, true)
  assert.equal((await rpc(COMPLETE, receipt)).duplicate, true)
  assert.equal((await context).data.revision, 'live-revision')
  assert.equal((await model('status')).data.viewerReady, true)
})

test('detach releases pending reads, and delayed cleanup cannot detach a replacement', async t => {
  const { rpc, post, mount, model } = await workbench(t)
  const first = await mount()
  const poll = rpc(POLL, { afterRevision: 0, timeoutMs: 1000 })
  assert.equal((await model('wait')).data.viewerReady, true)
  const read = model('context')
  const { command } = await poll
  assert.equal(command.action, 'get_context')
  await post('detach', first)
  assert.match((await read).summary, /not mounted/)
  assert.equal((await model('status')).data.viewerReady, false)
  const recovering = model('wait')
  await mount()
  const next = rpc(POLL, { afterRevision: command.revision, timeoutMs: 1000 })
  await post('detach', first)
  assert.equal((await recovering).data.viewerReady, true)
  const following = model('context')
  const { command: fresh } = await next
  assert.notEqual(fresh.commandId, command.commandId)
  await rpc(COMPLETE, { commandId: fresh.commandId, applied: true, message: 'restored', state: { context: { status: 'ready' } } })
  assert.equal((await following).data.status, 'ready')
})

test('an old poll cannot keep an idle channel ready, but a live poll can restore it', async t => {
  const { rpc, mount, model, post } = await workbench(t)
  const generation = await mount()
  await rpc(POLL, { afterRevision: 0, timeoutMs: 0 })
  const now = Date.now
  t.mock.method(Date, 'now', () => now() + 7000)
  // The upstream command store would still consider this poll fresh for 35s.
  const stale = await model('status')
  assert.equal(stale.data.viewerReady, false)
  assert.equal(stale.data.status, 'unavailable')
  const waiting = model('wait')
  const active = rpc(POLL, { afterRevision: 0, timeoutMs: 1000 })
  assert.equal((await waiting).data.viewerReady, true)
  await post('detach', generation)
  assert.equal((await active).command, null)
})

test('only command polls retry on a transient network failure', async () => {
  const controller = new AbortController()
  const run = (name, send) => sendRendererRpc('tools/call', { name }, controller.signal, send)
  let attempts = 0
  const dropped = () => { attempts++; throw new TypeError('Failed to fetch') }
  assert.equal(await run(POLL, () => attempts ? 'recovered' : dropped()), 'recovered')
  for (const [name, count] of [[POLL, 2], [COMPLETE, 1], ['sequence.generate_workspace_export', 1]]) {
    attempts = 0
    await assert.rejects(run(name, dropped), /Failed to fetch/)
    assert.equal(attempts, count)
  }
  attempts = 0
  await assert.rejects(run(POLL, () => { attempts++; throw new Error('Access denied') }), /Access denied/)
  assert.equal(attempts, 1)
  attempts = 0
  await assert.rejects(run(POLL, () => { controller.abort(); dropped() }), { name: 'AbortError' })
  assert.equal(attempts, 1)
})

test('idle viewers share HTTP slots and never queue a completion behind polls', async () => {
  const controller = new AbortController()
  const args = { name: POLL, arguments: { timeoutMs: 1000 } }
  const firstRound = Promise.withResolvers()
  const starts = []
  const polls = Array.from({ length: 9 }, (_, i) =>
    sendRendererRpc('tools/call', args, controller.signal, async params => {
      starts.push([i, params.arguments.timeoutMs])
      await firstRound.promise
    }))
  assert.equal(starts.length, 3)
  const ack = sendRendererRpc('tools/call', { name: COMPLETE }, controller.signal, () => 'ack')
  assert.equal(await ack, 'ack')
  firstRound.resolve()
  await Promise.all(polls)
  assert.deepEqual(starts.map(([i]) => i), polls.map((_, i) => i))
  assert.ok(starts[3][1] > 0 && starts[3][1] < 1000)
  assert.equal(args.arguments.timeoutMs, 1000)
})

test('a lost poll response retries the same revision within the read deadline', async t => {
  const timeouts = []
  const dropped = new AbortController()
  t.mock.method(AbortSignal, 'timeout', ms => {
    timeouts.push(ms)
    return timeouts.length === 1 ? dropped.signal : new AbortController().signal
  })
  const poll = { name: POLL, arguments: { afterRevision: 8, timeoutMs: 1000 } }
  const inputs = []
  const result = await sendRendererRpc('tools/call', poll, new AbortController().signal, (input, signal) => {
    inputs.push(input)
    if (inputs.length > 1) return 'next'
    dropped.abort(new DOMException('Timed out', 'TimeoutError'))
    signal.throwIfAborted()
  })
  assert.equal(result, 'next')
  assert.deepEqual(inputs, [poll, poll])
  assert.equal(timeouts.length, 2)
  assert.ok(timeouts.every(ms => ms > 1000) && timeouts[0] + timeouts[1] < 5000)
})

test('a draft references only a live selection and its revision', async t => {
  const { sessionId, rpc, post, mount, model } = await workbench(t)
  await mount()
  let afterRevision = 0
  async function selection(activeTarget) {
    const poll = rpc(POLL, { afterRevision, timeoutMs: 1500 })
    assert.equal((await model('wait')).data.viewerReady, true)
    const read = post('selection')
    const { command } = await poll
    assert.equal(command.action, 'get_context')
    afterRevision = command.revision
    const context = { status: 'ready', sessionId, revision: 'live-' + afterRevision,
      sections: { selection: { activeTarget, selection: { privateContent: 'not-for-draft' } } } }
    await rpc(COMPLETE, { commandId: command.commandId, applied: true, message: 'live', state: { context } })
    return read
  }
  for (const kind of ['record', 'alignment']) assert.deepEqual(await selection({ kind }), { target: null })
  const picked = await selection({ kind: 'alignment-columns', startColumn: 2, endColumn: 4, rowIds: ['row'] })
  assert.equal(picked.contextRevision, 'live-3')
  assert.deepEqual(picked.target, { kind: 'alignment-columns', startColumn: 2, endColumn: 4 })
  assert.equal(JSON.stringify(picked).includes('not-for-draft'), false)
})

test('placement waits for the outgoing view checkpoint even after a full save', async t => {
  const { sessionId, rpc, post, mount, model } = await workbench(t)
  await mount()
  const poll = rpc(POLL, { afterRevision: 0, timeoutMs: 1500 })
  assert.equal((await model('wait')).data.viewerReady, true)
  const move = post('placement', { placement: 'inline' })
  const { command: save } = await poll
  assert.equal(save.action, 'save_session')
  const session = { savedSessionId: sessionId, name: save.name, sha256: 'f'.repeat(64), size: 10 }
  await rpc(COMPLETE, { commandId: save.commandId, applied: true, message: 'saved', state: { session } })
  const next = rpc(POLL, { afterRevision: save.revision, timeoutMs: 1500 })
  const { command } = await Promise.race([next, move])
  assert.equal(command?.action, 'dsh_flush_checkpoint')
  await rpc(COMPLETE, { commandId: command.commandId, applied: true, message: 'persisted' })
  assert.equal((await move).scene.placement, 'inline')
})
