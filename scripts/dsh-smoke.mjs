// Exercise the packed plugin against an installed DSH, without a model call or a user profile.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { ROUTE } from '../src/workbench-contract.js'

const dsh = process.env.DSH_BIN || 'dsh'
const dir = await realpath(await mkdtemp(join(tmpdir(), 'sequence-dsh-')))
const cwd = join(dir, 'workspace')
const env = { ...process.env, HOME: dir, USERPROFILE: dir, DSH_HOME: join(dir, 'dsh'), DSH_AGENTS_HOME: join(dir, 'agents') }
const fixture = 'LOCUS       TEST       4 bp    DNA     linear   SYN 01-JAN-2000\nORIGIN\n        1 acgt\n//\n'

async function preview(login, owner, saved) {
  const signal = AbortSignal.timeout(15_000)
  const auth = await fetch(login, { signal, redirect: 'manual' })
  const cookie = auth.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie, 'DSH did not issue a browser session')
  const { origin } = new URL(login)
  const headers = { cookie, origin, 'content-type': 'application/json' }
  const file = join(cwd, 'fixture.gb').replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')
  const address = 'dsh-resource://file/session/' + encodeURIComponent(owner) + '/' + file
  async function openPreview() {
    const response = await fetch(origin + ROUTE + '/api', {
      method: 'POST', headers, signal, body: JSON.stringify({ owner, action: 'preview', address }),
    })
    const body = await response.json()
    assert.equal(response.status, 200, body.error)
    assert.equal(body.scene.title, 'fixture.gb')
    assert.equal(body.scene.placement, 'sidebar')
    assert.ok(body.version)
    return body
  }
  const body = await openPreview()
  const frame = await fetch(origin + ROUTE + '/frame/' + encodeURIComponent(owner) + '/' + body.scene.id, { headers, signal })
  assert.equal(frame.status, 200)
  assert.match(frame.headers.get('content-type'), /text\/html/)
  assert.match(frame.headers.get('content-security-policy'), /sandbox allow-scripts/)
  assert.ok((await frame.text()).includes('DecompressionStream'), 'Missing viewer runtime')
  if (saved) {
    assert.equal(body.version, saved.version)
    assert.equal(body.scene.id, saved.viewerId, 'Cold session lost the saved preview')
    return
  }
  assert.equal((await openPreview()).scene.id, body.scene.id)
  await writeFile(join(cwd, 'fixture.gb'), fixture.replace('ORIGIN', 'DEFINITION  Updated fixture.\nORIGIN'))
  const updated = await openPreview()
  assert.notEqual(updated.version, body.version)
  assert.notEqual(updated.scene.id, body.scene.id)
  return { owner, version: updated.version, viewerId: updated.scene.id }
}

async function checkHost({ patch, saved }) {
  // Profile options must precede the flags forwarded to the Web app.
  const args = ['web', ...(patch ? ['--patch', patch] : []), '--no-open', '--host', '127.0.0.1', '--port', '0']
  const host = spawn(dsh, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise(resolve => host.once('close', resolve))
  let diagnostics = ''
  host.on('error', error => { diagnostics = error.message })
  host.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-3000) })
  const timeout = setTimeout(() => host.kill('SIGKILL'), 45_000)
  try {
    let login, owner = saved?.owner
    for await (const line of createInterface({ input: host.stdout })) {
      // Keep the temporary login URL out of test logs and only use loopback.
      const match = /^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)$/.exec(line)
      if (match) login = match[1]
      if (line.startsWith('sequence-probe ')) {
        const result = JSON.parse(line.slice('sequence-probe '.length))
        if (result.error) throw new Error(result.error)
        owner = result.owner
      }
      if (login && owner) return await preview(login, owner, saved)
    }
    throw new Error('DSH smoke test did not start. ' + diagnostics.replace(/token=\S+/g, 'token=[redacted]'))
  } finally {
    host.kill()
    await closed
    clearTimeout(timeout)
  }
}

try {
  await mkdir(cwd)
  await writeFile(join(cwd, 'fixture.fa'), '>TEST\nACGT\n')
  await writeFile(join(cwd, 'fixture.gb'), fixture)
  const probe = fileURLToPath(new URL('./dsh-probe.mjs', import.meta.url))
  const patch = join(dir, 'probe.yml')
  await writeFile(patch, '- insert:\n    - id: sequence-probe\n      name: ' + JSON.stringify(probe) + '\n')
  const version = execFileSync(dsh, ['--version'], { cwd, env, encoding: 'utf8' }).trim()
  const archive = join(dir, manifest.name + '-' + manifest.version + '.tgz')
  execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--silent', '--pack-destination', dir], { env })
  execFileSync(dsh, ['plugin', '--profile', 'web', 'add', archive], { cwd, env, timeout: 90_000 })
  const saved = await checkHost({ patch })
  // Restart without the probe so DSH must resolve a stored session without a live agent.
  await checkHost({ saved })
  console.log(`DSH ${version} + ${manifest.name} ${manifest.version} passed both open tools, examples, operations, viewers, GenBank preview, refresh and cold restart.`)
} finally {
  await rm(dir, { recursive: true, force: true })
}
