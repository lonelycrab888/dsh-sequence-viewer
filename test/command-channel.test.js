import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { readWorkbenchResponse, sendRendererRpc, WorkbenchAccessError } from '../src/command-transport.js'
import { apply, inject } from '../src/index.js'
import { ROUTE } from '../src/workbench-contract.js'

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
  const routes = new Map()
  const ownerPeer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const scope = { sessionId: agent.id, roots: [{ host: { kind: 'local' }, rootDir: root }] }
  const policy = { mode: 'read-only', workspaceRoot: root }
  const workspaceFiles = {
    scopeOf: async id => id === agent.id ? scope : undefined,
    stat: async (received, location) => {
      assert.equal(received, scope)
      assert.deepEqual(location, { path: join(root, 'example.fa') })
      return { absolutePath: location.path, version: 'v1' }
    },
  }
  let dispose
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
    sessions: new Map([[agent.id, agent.session]]),
    workspaceFiles,
    sandboxPolicy: { resolve: () => policy },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  })
  const call = args => tools.get('sequence_workbench').execute(args, { agent })
  const opened = await tools.get('sequence_open').execute({ path: 'example.fa', placement: 'sidebar' }, { agent })
  assert.equal(opened.ok, true, opened.summary)
  const { viewerId } = opened.data
  async function api(peer, body) {
    const req = Readable.from([Buffer.from(body)])
    req.method = 'POST'
    req.headers = { 'content-type': 'application/json' }
    const res = new EventEmitter()
    let result
    res.writeHead = status => { res.status = status }
    res.end = text => { result = JSON.parse(text) }
    await routes.get(ROUTE + '/api').handler(req, res, peer)
    return { status: res.status, result }
  }
  async function post(action, details = {}) {
    const body = JSON.stringify({ owner: agent.id, viewerId, action, ...details })
    const { status, result } = await api(ownerPeer, body)
    assert.equal(status, 200, result?.error)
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
    sessionId, rpc, post, routes, api, ownerPeer, viewerId, workspaceFiles, owner: agent.id,
    call, scope, policy, root,
    focused: (name, args) => tools.get(name).execute({ viewerId, ...args }, { agent }),
    mount: () => rpc('sequence.update_viewer_lifecycle', { resourceUri, status: 'loading' }),
    model: action => call({ action, viewerId }),
  }
}

test('DSH 0.4 opens files, lists viewers and catalogs, and previews versioned GenBank resources', async t => {
  const { call, owner, post, root, scope, viewerId, workspaceFiles } = await workbench(t)
  const name = 'sample #1.gb'
  const path = join(root, name)
  await writeFile(path, 'LOCUS       TEST       4 bp    DNA     linear   SYN 01-JAN-2000\nORIGIN\n        1 acgt\n//\n')
  const address = 'dsh-resource://file/session/' + owner + '/' + path.split('/').map(encodeURIComponent).join('/')
  let version = 'gb-v1'
  let calls = 0
  workspaceFiles.stat = async (received, location, signal) => {
    assert.equal(received, scope)
    assert.deepEqual(location, { path })
    if (signal) signal.throwIfAborted()
    calls++
    return { absolutePath: path, version }
  }
  const opened = await call({ action: 'open', path: name })
  assert.equal(opened.ok, true, opened.summary)
  assert.equal(opened.scene.title, name)
  const preview = await post('preview', { address })
  assert.equal(preview.version, version)
  assert.equal(preview.scene.placement, 'sidebar')
  assert.equal(preview.scene.title, name)
  assert.equal((await post('preview', { address })).scene.id, preview.scene.id)
  version = 'gb-v2'
  const updated = await post('preview', { address })
  assert.notEqual(updated.scene.id, preview.scene.id)
  assert.equal(updated.version, version)
  const viewers = await call({ action: 'viewers' })
  assert.deepEqual(new Set(viewers.data.viewers.map(item => item.viewerId)),
    new Set([viewerId, opened.scene.id, preview.scene.id, updated.scene.id]))
  assert.ok((await call({ action: 'examples' })).data.examples.length > 0)
  assert.ok((await call({ action: 'operations' })).data.operations.some(item => item.name === 'sequence.get_context'))
  assert.equal(calls, 4)
})

test('DSH 0.4 never treats remote or invalid bindings as a local workspace', async t => {
  const { api, call, owner, ownerPeer, root, scope, workspaceFiles } = await workbench(t)
  let stats = 0
  workspaceFiles.stat = async () => { stats++; return { version: 'unexpected' } }
  const address = 'dsh-resource://file/session/' + owner + '/example.fa?view=full&host=remote%201#preview'
  const preview = await api(ownerPeer, JSON.stringify({ owner, action: 'preview', address }))
  assert.equal(preview.status, 400)
  assert.match(preview.result.error, /local DSH workspace/)
  const local = { host: { kind: 'local' }, rootDir: root }
  const remote = { host: { kind: 'exec-host', id: 'remote 1' }, rootDir: root }
  // Neither a stale session header nor a legacy field can authorize a 0.4 path.
  for (const roots of [null, [], [remote], [local, local], [{ host: local.host }], [{ ...local, rootDir: '.' }]]) {
    workspaceFiles.scopeOf = async () => ({ ...scope, workspaceRoot: root, roots })
    const result = await call({ action: 'open', path: 'example.fa' })
    assert.equal(result.ok, false)
    assert.match(result.summary, /local DSH workspace/)
  }
  assert.equal(stats, 0)
})

test('DSH 0.4 file access errors do not trigger a retry with the legacy signature', async t => {
  const { call, scope, workspaceFiles, root, owner, api, ownerPeer } = await workbench(t)
  const locations = []
  workspaceFiles.stat = async (received, location) => {
    assert.equal(received, scope)
    locations.push(location)
    throw new Error('Workspace file access denied.')
  }
  const opened = await call({ action: 'open', path: 'example.fa' })
  assert.equal(opened.ok, false)
  assert.match(opened.summary, /access denied/)
  const address = 'dsh-resource://file/session/' + owner + '/example.fa'
  const preview = await api(ownerPeer, JSON.stringify({ owner, action: 'preview', address }))
  assert.equal(preview.status, 400)
  assert.match(preview.result.error, /access denied/)
  const path = join(root, 'example.fa')
  assert.deepEqual(locations, [{ path }, { path }])
  assert.equal((await call({ action: 'viewers' })).data.viewers.length, 1)
})

test('DSH 0.4 confines files to the current local root and invalidates viewers after a move', async t => {
  const { call, model, root, scope, workspaceFiles } = await workbench(t)
  const next = join(root, 'new')
  await mkdir(next)
  await writeFile(join(next, 'example.fa'), '>new\nACGT\n')
  await symlink(join(root, 'example.fa'), join(next, 'outside.fa'))
  scope.roots = [{ host: { kind: 'exec-host', id: 'remote' }, rootDir: root }, { host: { kind: 'local' }, rootDir: next }]
  let stats = 0
  workspaceFiles.stat = async (received, location) => {
    assert.equal(received, scope)
    assert.deepEqual(location, { path: join(next, 'example.fa') })
    stats++
    return { version: 'new' }
  }
  assert.match((await model('status')).summary, /unavailable/)
  assert.deepEqual((await call({ action: 'viewers' })).data.viewers, [])
  for (const path of ['../example.fa', 'outside.fa']) {
    assert.match((await call({ action: 'open', path })).summary, /outside this DSH workspace/)
  }
  const moved = await call({ action: 'open', path: 'example.fa' })
  assert.equal(moved.ok, true, moved.summary)
  assert.equal(stats, 1)
})

test('DSH 0.4 allows writes only while the sandbox policy still matches the workspace binding', async t => {
  const { api, focused, owner, ownerPeer, policy, root, rpc, scope, sessionId, viewerId } = await workbench(t)
  const alias = join(root, 'workspace-link')
  await symlink(root, alias, 'dir')
  policy.mode = 'workspace-write'
  scope.roots[0].rootDir = alias
  policy.workspaceRoot = alias
  await rpc('sequence.create_workspace_export_directory', { name: 'exports' })
  assert.ok((await stat(join(root, 'exports'))).isDirectory())
  policy.workspaceRoot = join(root, 'exports')
  const denied = await focused('sequence_export', { format: 'fasta', workspacePath: 'result.fa' })
  assert.equal(denied.ok, false)
  assert.match(denied.summary, /workspace has changed/)
  const { status, result } = await api(ownerPeer, JSON.stringify({
    owner, viewerId, action: 'rpc', method: 'tools/call',
    params: { name: 'sequence.create_workspace_export_directory', arguments: { sessionId, name: 'stale' } },
  }))
  assert.equal(status, 400)
  assert.match(result.error, /workspace has changed/)
  await assert.rejects(stat(join(root, 'stale')), { code: 'ENOENT' })
})

test('DSH authenticates both routes and only the live owner can access the viewer', async t => {
  const { routes, api, ownerPeer, viewerId, owner } = await workbench(t)
  assert.ok(!inject.includes('connection'))
  const frame = routes.get(ROUTE + '/frame')
  assert.equal(frame.kind, 'prefix')
  assert.equal(frame.auth, 'required')
  assert.equal(routes.get(ROUTE + '/api').kind, 'exact')
  assert.equal(routes.get(ROUTE + '/api').auth, 'required')
  const request = new Request('http://localhost' + frame.path + '/' + owner + '/' + viewerId)
  for (const [peer, expected] of [
    [undefined, 401], [{}, 403],
    [{ principal: { kind: 'guest' }, signal: ownerPeer.signal }, 403],
    [{ ...ownerPeer, signal: AbortSignal.abort() }, 401],
  ]) {
    // Even an in-process resource read must reject before looking up the viewer.
    assert.equal((await frame.resource(request, peer)).status, expected)
    assert.equal((await api(peer, 'not JSON')).status, expected)
    assert.equal((await api(peer, JSON.stringify({ owner, viewerId, action: 'setup', peer: ownerPeer }))).status, expected)
  }
  const response = await frame.resource(request, ownerPeer)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /sandbox allow-scripts/)
  assert.match(await response.text(), /DecompressionStream/)
  const other = await api(ownerPeer, JSON.stringify({ owner: 'unknown', viewerId, action: 'setup' }))
  assert.equal(other.status, 400)
  assert.match(other.result.error, /owning DSH conversation/)
})

test('revoking a DSH peer cancels its outstanding renderer poll', { timeout: 4000 }, async t => {
  const { mount, api, model, ownerPeer, owner, viewerId, sessionId } = await workbench(t)
  await mount()
  const controller = new AbortController()
  const pending = api({ ...ownerPeer, signal: controller.signal }, JSON.stringify({
    owner, viewerId, action: 'rpc', method: 'tools/call',
    params: { name: POLL, arguments: { sessionId, afterRevision: 0, timeoutMs: 8000 } },
  }))
  assert.equal((await model('wait')).data.viewerReady, true)
  controller.abort()
  const { status, result } = await pending
  assert.equal(status, 401)
  assert.deepEqual(Object.keys(result), ['error'])
  assert.equal((await model('status')).data.viewerReady, false)
})

test('cancelling an older poll does not mark a replacement viewer offline', { timeout: 4000 }, async t => {
  const { mount, api, model, rpc, ownerPeer, owner, viewerId, sessionId } = await workbench(t)
  await mount()
  const controller = new AbortController()
  const pending = api({ ...ownerPeer, signal: controller.signal }, JSON.stringify({
    owner, viewerId, action: 'rpc', method: 'tools/call',
    params: { name: POLL, arguments: { sessionId, afterRevision: 0, timeoutMs: 8000 } },
  }))
  assert.equal((await model('wait')).data.viewerReady, true)
  await mount()
  await rpc(POLL, { afterRevision: 0, timeoutMs: 0 })
  controller.abort()
  assert.equal((await pending).status, 401)
  assert.equal((await model('status')).data.viewerReady, true)
})

test('read-only DSH sessions reject workspace writes from both tools and the iframe', async t => {
  const { focused, ownerPeer, owner, viewerId, sessionId, api } = await workbench(t)
  const model = await focused('sequence_export', { format: 'fasta', workspacePath: 'output.fa' })
  assert.equal(model.ok, false)
  assert.match(model.summary, /read-only/)
  const { status, result } = await api(ownerPeer, JSON.stringify({
    owner, viewerId, action: 'rpc', method: 'tools/call',
    params: { name: 'sequence.prepare_workspace_export', arguments: { sessionId } },
  }))
  assert.equal(status, 400)
  assert.match(result.error, /read-only/)
})

test('selection and feature tools round-trip through authenticated renderer commands', { timeout: 6000 }, async t => {
  const { rpc, model, mount, focused, sessionId } = await workbench(t)
  await mount()
  let afterRevision = 0
  async function roundTrip(name, args, action, state) {
    const poll = rpc(POLL, { afterRevision, timeoutMs: 1500 })
    assert.equal((await model('wait')).data.viewerReady, true)
    const response = focused(name, args)
    const { command } = await poll
    assert.equal(command?.action, action)
    afterRevision = command.revision
    await rpc(COMPLETE, { commandId: command.commandId, applied: true, message: 'live', state })
    const result = await response
    assert.equal(result.ok, true, result.summary)
    return { request: command.request, data: result.data }
  }
  const target = { kind: 'sequence-range', start: 2, end: 3 }
  const context = { sessionId, status: 'ready', revision: 'rev-1', sections: { selection: { activeTarget: target } } }
  const selection = await roundTrip('sequence_read_selection', { expectedRevision: 'rev-1' }, 'get_context', { context })
  assert.equal(selection.request.expectedRevision, 'rev-1')
  assert.equal(selection.request.scope, 'selection')
  assert.deepEqual(selection.data.sections.selection.activeTarget, target)
  const query = { target: 'features', items: [{ label: 'DemoLabel', start: 2, end: 3 }] }
  const features = await roundTrip('sequence_find_features', { query: 'DemoLabel' }, 'query_viewer', { query })
  assert.equal(features.request.target, 'features')
  assert.equal(features.request.query, 'DemoLabel')
  assert.deepEqual(features.data.result.items, query.items)
})

test('a cancelled file preview cannot cancel the next preview for the same version', { timeout: 4000 }, async t => {
  const { workspaceFiles, api, ownerPeer, owner, model } = await workbench(t)
  const lookups = [Promise.withResolvers(), Promise.withResolvers()]
  const versions = [Promise.withResolvers(), Promise.withResolvers()]
  let count = 0
  workspaceFiles.stat = () => {
    lookups[count].resolve()
    return versions[count++].promise
  }
  const controller = new AbortController()
  const body = JSON.stringify({ owner, action: 'preview', address: 'dsh-resource://file/session/' + owner + '/example.fa' })
  const first = api({ ...ownerPeer, signal: controller.signal }, body)
  await lookups[0].promise
  const second = api(ownerPeer, body)
  await lookups[1].promise
  for (const version of versions) version.resolve({ version: 'v1' })
  await Promise.resolve()
  controller.abort()
  assert.equal((await first).status, 401)
  const { status, result } = await second
  assert.equal(status, 200, result?.error)
  assert.equal(result.version, 'v1')
  const native = (await model('viewers')).data.viewers.filter(view => view.native)
  assert.deepEqual(native.map(view => view.viewerId), [result.scene.id])
})

test('DSH plain-text rejections are actionable and are never retried as network errors', async () => {
  for (const [status, message] of [[401, /身份验证/], [403, /所有者/], [503, /暂不可用/]]) {
    let attempts = 0
    const request = () => {
      attempts++
      return readWorkbenchResponse(new Response('rejected', { status }), true)
    }
    await assert.rejects(sendRendererRpc('tools/call', { name: POLL }, new AbortController().signal, request),
      error => error instanceof WorkbenchAccessError && message.test(error.message))
    assert.equal(attempts, 1)
  }
  await assert.rejects(readWorkbenchResponse(new Response('unauthorized', { status: 401 }), false), /authenticate/)
  await assert.rejects(readWorkbenchResponse(new Response('<html>error</html>', { status: 502 }), false), /HTTP 502/)
  await assert.rejects(readWorkbenchResponse(Response.json({ error: 'File unavailable' }, { status: 400 })), /File unavailable/)
  assert.deepEqual(await readWorkbenchResponse(Response.json({ ok: true })), { ok: true })
})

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

test('unmounting a queued viewer releases it immediately without sending a stale poll', { timeout: 2000 }, async () => {
  const blocked = Promise.withResolvers()
  const queued = new AbortController()
  const send = (signal, callback) => sendRendererRpc('tools/call', { name: POLL }, signal, callback)
  const active = Array.from({ length: 3 }, () => send(new AbortController().signal, () => blocked.promise))
  try {
    const cancelled = send(queued.signal, () => assert.fail('unmounted viewer polled'))
    queued.abort()
    await assert.rejects(cancelled, { name: 'AbortError' })
  } finally {
    blocked.resolve()
    await Promise.all(active)
  }
  assert.equal(await send(new AbortController().signal, () => 'ready'), 'ready')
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
