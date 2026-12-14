import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { describeFile, describeTarget, fileType, normalizeSummary } from '../src/workbench-ui.js'

test('file summaries include counts but do not retain arbitrary frame data', () => {
  assert.equal(fileType('a.long.name.GBFF.bgz'), 'GenBank')
  assert.equal(fileType('two.afa.gz'), 'Aligned FASTA')
  assert.equal(fileType('test.fastq'), 'FASTQ')
  assert.equal(fileType('tree.phy.gz'), 'PHYLIP')
  const summary = normalizeSummary({
    mode: 'sequence', molecule: 'dna', length: 2400, features: 10, selected: true, text: 'not-a-label',
  })
  assert.equal(describeFile('sample.gb', summary, true), 'GenBank  ·  2,400 bp  ·  10 条注释')
  assert.equal('text' in summary, false)
  assert.equal(normalizeSummary({ mode: 'sequence', length: -1 }), null)
  assert.equal(normalizeSummary({ mode: 'other', length: 1 }), null)
  const alignment = normalizeSummary({ mode: 'alignment', length: 60, rows: 4, selected: 'false' })
  assert.equal(alignment.selected, false)
  assert.equal(describeFile('a.sto', alignment, false), 'Stockholm  ·  4 sequences  ·  60 columns')
  assert.equal(describeFile('one.afa', { ...alignment, rows: 1, length: 1 }, false), 'Aligned FASTA  ·  1 sequence  ·  1 column')
})

test('draft captions respect one-based ranges, rows and disjoint selections', () => {
  assert.equal(describeTarget({ kind: 'sequence-range', start: 2, end: 7 }, true), '位置 2–7')
  assert.equal(describeTarget({ kind: 'alignment-columns', startColumn: 8, endColumn: 8 }, true), '第 8 列')
  assert.equal(describeTarget({ kind: 'sequence-range', start: 8, end: 8 }, false), 'position 8')
  assert.equal(describeTarget({ kind: 'alignment-columns', startColumn: 1, endColumn: 1 }, false), 'column 1')
  assert.equal(describeTarget({ kind: 'alignment-rows', rowCount: 3 }, false), '3 rows')
  assert.equal(describeTarget({ kind: 'sequence-range', start: 98, end: 2, wraparound: true, length: 5 }, false), '5 residues')
  assert.equal(describeTarget({ kind: 'sequence-range', discontinuous: true, start: 2, end: 19 }, true), '')
})

// Exercise the UI shipped in the sandbox, using the same JSX capture pattern
// as display.test.js. The pinned renderer supplies React at runtime.
function controls(language, environment = {}) {
  const gz = readFileSync(new URL('../lib/sequence-viewer/views/app.js.gz', import.meta.url))
  const bundle = gunzipSync(gz).toString()
  const start = bundle.indexOf('var dshView =')
  const end = bundle.indexOf('function Xse(', start)
  assert.ok(start >= 0 && end > start)
  const posted = [], events = {}
  const parent = { postMessage: event => posted.push(event) }
  const view = runInNewContext(bundle.slice(start, end) + '\ndshView', {
    window: { addEventListener: (name, handler) => { events[name] = handler }, parent },
    document: { createElement: () => ({}) },
    navigator: { language },
    Y: { createElement: (type, props, ...children) => ({ type, props, children }), useEffect: fn => fn() },
    ...environment,
  })
  return { view, posted, events, parent }
}

test('the installed grid lets users change wrap width, toggle tracks and clear a range in place', () => {
  const { view } = controls('zh-CN')
  const calls = []
  const grid = view.GridTools({
    auto: true, width: 20, features: 3, showFeatures: true, ranges: [{ start: 9, end: 14 }],
    changeWidth: value => calls.push(value), toggleFeatures: () => calls.push('features'), clear: () => calls.push('clear'),
  })
  const [wrap, features, selection] = grid.children
  const select = wrap.children[0].props
  assert.equal(select.value, 0)
  assert.equal(select['aria-label'], '每行字符数')
  select.onChange({ target: { value: '60' } })
  assert.equal(features.props['aria-pressed'], true)
  features.props.onClick()
  assert.equal(selection.children[0].children[0], '9–14')
  selection.children[1].props.onClick()
  assert.deepEqual(calls, [60, 'features', 'clear'])
})

test('the English renderer sends no source content or coordinates with selection notifications', () => {
  const { view, posted } = controls('en-US')
  assert.equal(view.t('Tools', '工具'), 'Tools')
  view.Summary({ mode: 'alignment', rows: 2, length: 14, selected: true, start: 5, source: 'private' })
  assert.equal(posted[0].method, 'dsh/summary')
  assert.deepEqual(normalizeSummary(posted[0].params), { mode: 'alignment', rows: 2, length: 14, selected: true })
  assert.equal('source' in posted[0].params || 'start' in posted[0].params, false)
})

test('find focuses the active search panel and leaves typing and open menus alone', () => {
  const calls = []
  class Field {
    focus() { calls.push('focus') }
    select() { calls.push('select') }
    scrollIntoView() {}
  }
  let menuOpen = false
  const { view, events } = controls('zh-CN', {
    document: {
      createElement: () => ({}),
      querySelectorAll: () => menuOpen ? [{ getClientRects: () => [{}] }] : [],
      querySelector: () => ({ getAttribute: () => 'search' }),
      getElementById: () => ({ querySelector: () => new Field() }),
    },
    HTMLInputElement: Field, HTMLButtonElement: class {}, requestAnimationFrame: fn => fn(),
  })
  const key = { key: '/', target: { closest: () => null }, preventDefault() {} }
  for (const mode of ['sequence', 'alignment']) {
    view.Header({ mode, leading: [], trailing: [], openPanel: panel => calls.push(panel) })
    events.keydown({ ...key, target: { closest: () => ({}) } })
    events.keydown({ ...key, isComposing: true })
    events.keydown({ ...key, ctrlKey: true })
    menuOpen = true
    events.keydown(key)
    menuOpen = false
    events.keydown(key)
  }
  assert.deepEqual(calls, ['inspect', 'focus', 'select', 'search', 'focus', 'select'])
})

test('Escape exits only a host-expanded viewer after the inner popup closes', () => {
  let menuOpen = false
  const { view, events, posted, parent } = controls('en-US', {
    document: {
      createElement: () => ({}),
      querySelectorAll: () => menuOpen ? [{ getClientRects: () => [{}] }] : [],
    },
  })
  view.Header({ mode: 'sequence', leading: [], trailing: [] })
  const escape = { key: 'Escape', preventDefault() {}, stopPropagation() {} }
  const data = { method: 'dsh/expanded', params: { expanded: true } }
  events.message({ source: {}, data })
  events.keydown(escape)
  events.message({ source: parent, data })
  menuOpen = true
  events.keydown(escape)
  assert.equal(posted.length, 0)
  menuOpen = false
  events.keydown(escape)
  assert.deepEqual(posted.map(event => event.method), ['dsh/leave-expanded'])
})
