// Compiled into the sandboxed renderer with its existing React instance.
// Only counts and a selection flag cross this boundary, never record content.
const zh = navigator.language.toLowerCase().startsWith('zh')
export const t = (english, chinese) => zh ? chinese : english
const post = (method, params) => window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*')

export function Summary({ mode, length, selected, molecule, features, rows }) {
  Y.useEffect(() => {
    post('dsh/summary', { mode, length, selected, molecule, features, rows })
  }, [mode, length, selected, molecule, features, rows])
  return null
}

const paths = {
  inspect: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm4.5 10.5 5.5 5.5',
  display: 'M4 7h8m4 0h4M4 17h3m4 0h9M12 5h4v4h-4zm-5 10h4v4H7z',
  copy: 'M9 9h11v12H9zM5 15H4V3h11v2',
  analyze: 'M4 20V4m0 16h16M8 15l4-5 3 2 5-7',
  edit: 'm4 16-1 5 5-1L21 7l-4-4L4 16Zm10-10 4 4M12 21h9',
  tracks: 'M3 5h6v2H3zm10 0h8M7 11h12v2H7zm-4 7h8m4-1h6v2h-6z',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  tasks: 'm3 6 2 2 3-4m3 2h10m-18 8 2 2 3-4m3 2h10m-10 5h7',
  rows: 'M3 5h18v5H3zm0 9h18v5H3z',
  details: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-9v.5',
  quality: 'M4 18V9m5 9V4m6 14v-6m5 6V7',
  chevron: 'm6 9 6 6 6-6',
}
function Glyph({ name }) {
  return <svg className="dsh-glyph" width="16" height="16" aria-hidden="true" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name] || paths.details} />
  </svg>
}

const panels = {
  Inspect: '查看与定位', Search: '查找', Display: '显示设置', 'Copy & share': '复制与分享',
  Analyze: '分析', 'Edit copy': '编辑副本', Tracks: '轨道', Export: '导出与保存', Tasks: '任务',
  'Tasks •': '任务 •', Rows: '序列行', Details: '详情', Quality: '质量', 'Quality report': '质量报告',
}
export function ToolLabel({ panel, label }) {
  const icon = ({ search: 'inspect', history: 'tasks' })[panel] ?? panel
  return <span className="dsh-panel-label">
    <Glyph name={icon} />{zh && Object.hasOwn(panels, label) ? panels[label] : label}
  </span>
}

export const labelWidth = zh ? 106 : 148
export const paneSlot = document.createElement('div')
function mountPanes(node) {
  if (node) node.appendChild(paneSlot)
}

let expanded = false
window.addEventListener('message', event => {
  if (event.source === window.parent && event.data?.method === 'dsh/expanded') {
    expanded = event.data.params?.expanded === true
  }
})

const interactive = 'input,textarea,select,[contenteditable="true"],[role="textbox"]'
function popupOpen() {
  return Array.from(document.querySelectorAll('[role=menu],[role=listbox],[role=dialog],[role=alertdialog],dialog[open]'))
    .some(node => node.getClientRects().length)
}

// Preserve the original source popover, mode switch, menu and controls.
// Open the existing search panel rather than maintaining a second search state.
export function Header({ leading, trailing, label, mode, openPanel }) {
  function find() {
    const alignment = mode === 'alignment'
    openPanel(alignment ? 'search' : 'inspect')
    requestAnimationFrame(() => {
      const item = document.querySelector(alignment
        ? '.bio-msa-inspector [aria-controls$="-search-panel"]'
        : '.bio-sequence-inspector [aria-controls$="-inspect-panel"]')
      const panel = item && document.getElementById(item.getAttribute('aria-controls'))
      const field = panel?.querySelector(alignment ? 'input:not([type=hidden])'
        : '.sequence-search-token, .sequence-search-field input:not([hidden])')
      if (field instanceof HTMLButtonElement) field.click()
      else field?.focus({ preventScroll: true })
      field?.scrollIntoView({ block: 'nearest' })
      if (field instanceof HTMLInputElement) field.select()
    })
  }
  Y.useEffect(() => {
    function onKey(event) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'Escape' && expanded && !popupOpen()) {
        event.preventDefault()
        event.stopPropagation()
        post('dsh/leave-expanded', {})
      }
      if (event.key === '/' && !event.target.closest?.(interactive) && !popupOpen()) {
        event.preventDefault()
        find()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  return <header className="dsh-bar" data-testid="viewer-header" aria-label={t(label, '序列查看器')}>
    {leading.map(({ id, content }) => <div key={id} className={'dsh-' + id}>{content}</div>)}
    <div className="dsh-tabs" ref={mountPanes} />
    <div className="dsh-flex" />
    <button type="button" className="dsh-find" onClick={find} aria-keyshortcuts="/"
      aria-label={t('Find', '查找')} title={t('Find (/)', '查找 (/)')}>
      <Glyph name="inspect" /><span>{t('Find', '查找')}</span><kbd>/</kbd>
    </button>
    {trailing.map(({ id, content }) => <div key={id} className={'dsh-' + id}>{content}</div>)}
  </header>
}

export function GridTools({ width, auto, changeWidth, showFeatures, toggleFeatures, features, first, last, ranges, clear }) {
  const wrap = t('Residues per line', '每行字符数')
  const selection = ranges.map(({ start, end }) => start === end ? String(start) : start + '–' + end).join(' + ')
  const reset = t('Clear selection', '清除选区')
  return <div className="bio-sequence-detail-heading dsh-grid-tools">
    <label className="dsh-wrap" title={wrap}>
      <select aria-label={wrap} value={auto ? 0 : width} onChange={event => changeWidth(Number(event.target.value))}>
        <option value={0}>{t('Auto', '自动')} · {width}</option>
        {[40, 50, 60, 80].map(value => <option key={value} value={value}>{value}{t(' / line', ' / 行')}</option>)}
      </select>
      <Glyph name="chevron" />
    </label>
    {features > 0 && <button type="button" className="dsh-features" aria-pressed={showFeatures}
      title={t('Toggle feature tracks', '显示或隐藏注释轨道')} onClick={toggleFeatures}>
      <Glyph name="tracks" />{t('Features', '注释')}
    </button>}
    {selection ? <div className="dsh-selection">
      <span title={selection}>{selection}</span>
      <button type="button" onClick={clear} title={reset + ' (Esc)'} aria-label={reset}>
        <svg width="14" height="14" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" /></svg>
      </button>
    </div> : <span className="dsh-range" title={t('Visible lines', '可见行')}>
      {t('Lines ', '行 ')}{first}–{last}
    </span>}
  </div>
}

const residueClasses = {
  'canonical-dna-base': '标准 DNA 碱基', 'canonical-rna-base': '标准 RNA 碱基', 'ambiguous-nucleotide': '不确定核苷酸',
  'standard-amino-acid': '标准氨基酸', 'ambiguous-amino-acid': '不确定氨基酸', 'special-amino-acid': '特殊氨基酸',
  gap: '缺口', insertion: '插入', termination: '终止', unknown: '未知',
}
export function residueLabel(value) {
  return zh && Object.hasOwn(residueClasses, value) ? residueClasses[value] : value
}

const msa = {
  referenceRow: '参考', columnHeader: '列', trackColumns: '比对列',
  previousHit: '上一个', nextHit: '下一个', 'searchScope.displayed': '当前显示行', 'searchScope.all': '所有未隐藏行',
  focusedCellSummary: '{label} · 第 {column, number} 列 · {symbol} · {residueClass}',
  'track.identity': '一致性', 'track.gaps': '缺口比例', 'track.nucleotideConservation': '核苷酸保守性',
  visibleColumns: '可见列 {start, number}–{end, number}', visibleRows: '可见 {count, number} 行',
  pinnedCellSelection: '{rowLabel} · 第 {column, number} 列', selectedRange: '选中列 {start, number}–{end, number}',
  selectedRangeCount: '{count, number} 列', focusSelectedRange: '定位选区', clearSelectedRange: '清除选区',
  searchMotifAria: '查找比对片段', searchMotifBothStrands: '查找片段（正反链）', searchMotif: '查找片段',
  jumpAlignmentColumnPlaceholder: '比对列', jumpReferenceCoordinatePlaceholder: '参考位置',
}
export const messages = zh ? Object.fromEntries(Object.entries(msa).map(([key, value]) =>
  ['codex.filePreview.msa.' + key, value])) : {}
