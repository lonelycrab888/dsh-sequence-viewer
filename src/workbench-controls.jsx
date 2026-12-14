import { useEffect, useState } from 'react'
import { describeFile } from './workbench-ui.js'

export const zh = navigator.language.toLowerCase().startsWith('zh')
export const label = zh ? {
  title: '序列与比对工作台', loading: '正在打开工作台…', retry: '重试', failed: '无法打开查看器',
  frameTimeout: '查看器未能启动，请检查 DSH 连接和登录状态后重试。',
  open: '移回对话', right: '移至右栏', back: '移回对话', close: '退出全屏', show: '查看右栏',
  ask: '询问选区', expand: '全屏查看', copied: '选区引用已加入对话草稿', dismiss: '关闭提示',
  moving: '正在保存并移动查看器…', asking: '正在引用选区…',
  hint: '先选择一段序列、注释或比对区域', missing: '选区已改变，请重新选择',
  draft: '无法写入对话草稿，请先打开对应的对话。', sidebar: '右栏查看器',
} : {
  title: 'Sequence & alignment workbench', loading: 'Opening workbench…', retry: 'Retry', failed: 'Couldn’t open viewer',
  frameTimeout: 'The viewer did not start. Check your DSH connection and sign-in, then try again.',
  open: 'Move to chat', right: 'Move to sidebar', back: 'Move to chat', close: 'Exit full screen', show: 'Show in sidebar',
  ask: 'Ask about selection', expand: 'Full screen', copied: 'Selection added to the chat draft', dismiss: 'Dismiss',
  moving: 'Saving and moving viewer…', asking: 'Adding selection…',
  hint: 'Select a range, annotation or alignment region first', missing: 'The selection changed. Select a range again.',
  draft: 'Couldn’t add the reference. Open the conversation and try again.', sidebar: 'Sidebar viewer',
}

const paths = {
  sidebar: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm11 0v16M6.5 12h5m-2.3-2.4 2.4 2.4-2.4 2.4',
  back: 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2',
  ask: 'M14 4H6a3 3 0 0 0-3 3v9a2 2 0 0 0 2 2h2v3l5-3h6a3 3 0 0 0 3-3v-4M18 2v6m-3-3h6M7 10h5m-5 4h8',
  expand: 'M8.5 3.5h-5v5m12-5h5v5m-17 7v5h5m12-5v5h-5',
  close: 'M3.5 8.5h5v-5m7 0v5h5m-17 7h5v5m7 0v-5h5',
  dismiss: 'm6 6 12 12M18 6 6 18',
  done: 'm5 12 4 4L19 6',
  error: 'M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
  retry: 'M4 10a8 8 0 1 1 1.5 7M4 4v6h6',
}

export function Icon({ name }) {
  return <svg className="sw-icon" width="17" height="17" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}

export function Action({ icon, text, hint, compact, busy, skin = '', ...props }) {
  const name = hint || text
  return <button type="button" className={`sw-action ${skin}`} aria-label={text}
    aria-description={name !== text ? name : undefined} data-hint={name}
    aria-busy={busy || undefined} {...props}>
    {busy ? <span className="sw-spinner" aria-hidden="true" /> : <Icon name={icon} />}
    {!compact && <span className="sw-action-label">{text}</span>}
  </button>
}

export function FileIdentity({ title, summary, detail }) {
  const subtitle = detail ?? describeFile(title, summary, zh)
  return <div className="sw-identity">
    <svg className="sw-mark" width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
      <rect width="36" height="36" rx="10" fill="currentColor" />
      <g strokeWidth="3.25" strokeLinecap="round">
        <path stroke="#fff" d="M9 10.5h8m-8 10h4m5 0h9m-7 5h4" />
        <path stroke="#95f1d4" d="M22 10.5h5m-15 5h10m-11 10h4" />
        <path stroke="#f6c377" d="M27 15.5h.01" />
      </g>
    </svg>
    <div className="sw-file">
      <span className="sw-title" title={title} dir="auto">{title}</span>
      {subtitle && <span className="sw-detail" title={subtitle}>{subtitle}</span>}
    </div>
  </div>
}

export function Feedback({ notice, dismiss }) {
  useEffect(() => {
    if (!notice || notice.error) return
    const timeout = setTimeout(() => dismiss(null), 3200)
    return () => clearTimeout(timeout)
  }, [notice, dismiss])
  if (!notice) return null
  return <div className={`sw-feedback${notice.error ? ' sw-error' : ''}`} role={notice.error ? 'alert' : 'status'}>
    <Icon name={notice.error ? 'error' : 'done'} />
    <span>{notice.text}</span>
    <Action icon="dismiss" text={label.dismiss} compact onClick={() => dismiss(null)} />
  </div>
}

export function Pending({ error, retry }) {
  return <div className={`sw-card sw-pending${error ? ' sw-error' : ''}`} role={error ? 'alert' : 'status'}>
    {error ? <Icon name="error" /> : <span className="sw-spinner" aria-hidden="true" />}
    <div className="sw-file">
      <strong>{error ? label.failed : label.loading}</strong>
      {error && <span className="sw-reason">{error.message}</span>}
    </div>
    {error && <Action icon="retry" text={label.retry} onClick={retry} />}
  </div>
}

export function SidebarLink({ title, open, move }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  async function restore() {
    setBusy(true)
    setError(null)
    try { await move() }
    catch (error) { setError(error.message) }
    finally { setBusy(false) }
  }
  return <div className="sw-card">
    <FileIdentity title={title} detail={[describeFile(title, null, zh), label.sidebar].filter(Boolean).join('  ·  ')} />
    <div className="sw-actions">
      <Action text={label.open} icon="back" skin="sw-move" busy={busy} disabled={busy} onClick={restore} />
      <Action text={label.show} icon="sidebar" skin="sw-primary" disabled={busy} onClick={open} />
    </div>
    {error && <div role="alert" className="sw-reason">{error}</div>}
  </div>
}
