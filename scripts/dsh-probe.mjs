// Loaded only by the isolated Web profile in dsh-smoke.mjs, never shipped.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const inject = ['agents', 'agentDefaultModel', 'tools']

export function apply(ctx) {
  // Wait for the profile's tool registrations without blocking the loader.
  ctx.get('loader').await().then(async () => {
    const { agent } = await ctx.agents.create({
      sessionId: 'session-' + randomUUID(),
      meta: { cwd: process.cwd() },
      agentOptions: ctx.agentDefaultModel.currentSelection(),
    })
    await agent.whenIdle()
    const signal = AbortSignal.timeout(20_000)
    async function call(name, args) {
      const calls = [{ id: randomUUID(), type: 'tool-call', name, arguments: JSON.stringify(args) }]
      const { results } = await ctx.tools.execute({ agent, calls, signal })
      const { result } = results[0]
      assert.equal(result.isError, false, result.content?.[0]?.text)
      assert.equal(result.value.ok, true, result.value.summary)
      return result.value
    }
    const workbench = (action, args) => call('sequence_workbench', { action, ...args })
    const first = await call('sequence_open', { path: 'fixture.gb' })
    const second = await workbench('open', { path: 'fixture.fa' })
    assert.equal(first.scene.title, 'fixture.gb')
    assert.equal(second.scene.title, 'fixture.fa')
    assert.ok((await workbench('examples')).data.examples.length)
    assert.ok((await workbench('operations')).data.operations.some(item => item.name === 'sequence.get_context'))
    const viewers = (await workbench('viewers')).data.viewers
    assert.deepEqual(new Set(viewers.map(view => view.viewerId)), new Set([first.scene.id, second.scene.id]))
    console.log('sequence-probe ' + JSON.stringify({ owner: agent.id }))
  }).catch(error => console.log('sequence-probe ' + JSON.stringify({ error: error.message })))
}
