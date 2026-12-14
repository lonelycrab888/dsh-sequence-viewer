import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { readWorkbenchResponse, sendRendererRpc, WorkbenchAccessError } from './command-transport.js'
import { BINARY_EXTENSIONS, EXTENSIONS, FRAME_ADDRESS, isViewerId, PLUGIN_ID, READ_SELECTION_TOOL, ROUTE } from './workbench-contract.js'
import { version } from '../package.json'
import css from './workbench.css'
import { Action, Feedback, FileIdentity, label, Pending, SidebarLink, zh } from './workbench-controls.jsx'
import { describeTarget, normalizeSummary } from './workbench-ui.js'
import { observeTheme, useExpandedView } from './workbench-window.js'

async function request(owner, action, params, signal) {
  const response = await fetch(`${ROUTE}/api`, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ owner, action, ...params }),
  })
  return readWorkbenchResponse(response, zh)
}

const placements = new Map()
const subscribers = new Set()
function subscribe(listener) {
  subscribers.add(listener)
  return () => subscribers.delete(listener)
}
function place(owner, id, placement) {
  placements.set(`${owner}:${id}`, placement)
  for (const listener of subscribers) listener()
}

function useSetup(owner, action, identity, revision) {
  const [ready, setReady] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const params = action === 'preview' ? { address: identity } : { viewerId: identity }
    const key = { owner, action, identity, revision }
    const failed = error => {
      if (!controller.signal.aborted) setReady({ ...key, error })
    }
    void request(owner, action, params, controller.signal).then(value => {
      if (!controller.signal.aborted) setReady({ ...key, value, failed })
    }, failed)
    return () => controller.abort()
  }, [owner, action, identity, revision])
  return ready?.owner === owner && ready.action === action && ready.identity === identity && ready.revision === revision ? ready : null
}

const workbenchScene = {
  kind: PLUGIN_ID,
  target: 'chat',
  match: {
    'tool/result': event => event.surfaceOp === 'append' && event.data.message?.isError !== true ? sceneMatch(event) : null,
    'tool/ptc-dispatch': event => !event.data.isError ? sceneMatch(event) : null,
  },
  start: (_context, match) => match.event.data.meta.scene,
  update: (context, match) => match.event.data.meta.scene ?? context.state,
  publication: () => 'immediate',
  buildViewNode: context => {
    const match = context.start
    if (!match) return null
    const current = context.current.get('chat')
    if (current?.location === match.location && current.data === context.state) return current
    return {
      key: context.key, kind: PLUGIN_ID, id: context.id, target: 'chat',
      anchorSeq: match.event.seq, location: match.location, visibility: 'visible',
      groupTree: 'turn', data: context.state,
    }
  },
}
function sceneMatch(event) {
  const { meta } = event.data
  return meta?.plugin === PLUGIN_ID && isViewerId(meta.scene?.id) ? { id: meta.scene.id, role: 'start' } : null
}

function WorkbenchFrame({ owner, setup, failed, layout, inputActions, move }) {
  const frame = useRef(null)
  const shell = useRef(null)
  const { id, title } = setup.scene
  const { expanded, toggle, setExpanded } = useExpandedView(shell, frame)
  const [summary, setSummary] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(null)
  const active = useRef(null)
  const lifecycle = useRef(null)
  const state = useRef(null)
  state.current = { inputActions, move, expanded }

  function report(error) {
    setNotice({ text: error.message, error: true })
  }
  function added() {
    setExpanded(false)
    setNotice({ text: label.copied })
  }

  async function run(action, task) {
    if (active.current) return
    active.current = action
    setBusy(action)
    setNotice(null)
    const signal = lifecycle.current.signal
    try {
      await task(signal)
    } catch (error) {
      if (!signal.aborted) report(error)
    } finally {
      if (!signal.aborted) {
        active.current = null
        setBusy(null)
      }
    }
  }

  useLayoutEffect(() => {
    const controller = new AbortController()
    const element = frame.current
    lifecycle.current = controller
    active.current = null
    let initialized = false
    let theme
    let moveTimer
    let mode = layout === 'sidebar' ? 'fullscreen' : 'inline'
    const send = message => element.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    const modes = layout === 'sidebar' && !state.current.move ? ['fullscreen'] : ['inline', 'fullscreen']
    const cleanupTheme = observeTheme(shell.current, next => {
      theme = next
      if (initialized) send({ method: 'ui/notifications/host-context-changed', params: { theme } })
    })
    let generation
    let resuming = false

    function setMode(next) {
      if (!modes.includes(next)) throw new Error('Unsupported display mode.')
      if (mode === next) return
      if (state.current.move) {
        if (active.current || moveTimer) throw new Error('A viewer action is already in progress.')
        const placement = next === 'fullscreen' ? 'sidebar' : 'inline'
        // Allow the viewer to accept the host reply and save its checkpoint first.
        const previous = mode
        void run('move', async () => {
          await new Promise(resolve => { moveTimer = setTimeout(resolve, 120) })
          moveTimer = null
          if (controller.signal.aborted) return
          try {
            await state.current.move?.(placement)
          } catch (error) {
            mode = previous
            send({ method: 'ui/notifications/host-context-changed', params: { displayMode: mode } })
            throw error
          }
        })
      }
      mode = next
    }

    async function onMessage(event) {
      if (event.source !== element.contentWindow || event.origin !== 'null' || event.data?.jsonrpc !== '2.0') return
      const { id: requestId, method, params } = event.data
      if (method === 'dsh/summary') {
        setSummary(normalizeSummary(params))
        return
      }
      if (method === 'dsh/leave-expanded') {
        setExpanded(false)
        return
      }
      if (method === 'ui/notifications/initialized') {
        initialized = true
        clearTimeout(initTimer)
        send({ method: 'ui/notifications/tool-result', params: setup.result })
        send({ method: 'dsh/expanded', params: { expanded: state.current.expanded } })
        return
      }
      if (requestId === undefined) return
      try {
        let result
        switch (method) {
          case 'ui/initialize':
            result = {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: 'DeepSeek Harness', version },
              hostCapabilities: { serverTools: {}, serverResources: {}, message: { text: {} } },
              hostContext: {
                displayMode: mode, availableDisplayModes: modes, locale: navigator.language,
                theme,
                platform: 'web',
              },
            }
            break
          case 'ui/request-display-mode':
            setMode(params.mode)
            result = { mode }
            break
          case 'ui/message': {
            const text = params.content?.filter(part => part.type === 'text').map(part => part.text).join('\n')
            if (!text || text.length > 8192) throw new Error('The selection reference is unavailable.')
            const hint = `Use ${READ_SELECTION_TOOL} with DSH viewerId ${id} and the expectedRevision above when provided.`
            if (!state.current.inputActions?.insertQuote(`${text}\n\n${hint}`)) throw new Error(label.draft)
            added()
            result = {}
            break
          }
          case 'tools/call':
          case 'resources/read':
            result = (await sendRendererRpc(method, params, controller.signal, (input, signal) =>
              request(owner, 'rpc', { viewerId: id, method, params: input }, signal))).result
            if (params.name === 'sequence.update_viewer_lifecycle' && params.arguments?.status === 'loading' && !result.isError) {
              generation = result.structuredContent?.generation
              if (!resuming) {
                resuming = true
                void request(owner, 'resume', { viewerId: id }, controller.signal).catch(error => {
                  if (!controller.signal.aborted) report(error)
                })
              }
            }
            break
          default:
            throw new Error(`Unsupported viewer host request ${method}.`)
        }
        if (!controller.signal.aborted) send({ id: requestId, result })
      } catch (error) {
        if (!controller.signal.aborted && error instanceof WorkbenchAccessError) return failed(error)
        if (!controller.signal.aborted) send({ id: requestId, error: { code: -32603, message: error.message } })
      }
    }

    window.addEventListener('message', onMessage, { signal: controller.signal })
    // A denied or broken sandboxed document never sends the initialization handshake.
    const initTimer = setTimeout(() => failed(new Error(label.frameTimeout)), 15_000)
    element.src = `${ROUTE}/frame/${encodeURIComponent(owner)}/${id}`
    return () => {
      send({ method: 'ui/resource-teardown', params: {} })
      cleanupTheme()
      clearTimeout(initTimer)
      clearTimeout(moveTimer)
      controller.abort()
      // A late cleanup from the previous placement must not detach its successor.
      if (generation) void request(owner, 'detach', { viewerId: id, generation }).catch(() => {})
    }
  }, [owner, setup, failed, id, layout])

  function ask() {
    if (!summary?.selected) return
    void run('ask', async signal => {
      const selection = await request(owner, 'selection', { viewerId: id }, signal)
      if (signal.aborted) return
      if (!selection.target) throw new Error(label.missing)
      const args = { viewerId: id, expectedRevision: selection.contextRevision }
      const range = describeTarget(selection.target, zh)
      const file = JSON.stringify(selection.title)
      const text = zh ? `请查看 ${file} 中的当前选区${range ? '（' + range + '）' : ''}。`
        : `Please inspect my selection in ${file}${range ? ' (' + range + ')' : ''}.`
      if (!state.current.inputActions?.insertQuote(`${text}\n${READ_SELECTION_TOOL} ${JSON.stringify(args)}`)) {
        throw new Error(label.draft)
      }
      added()
    })
  }

  const canAsk = summary?.selected && inputActions?.insertQuote
  const side = layout === 'sidebar'
  const detail = busy === 'move' ? label.moving : undefined
  return <section ref={shell} aria-label={label.title} className={`sw-frame sw-${layout}${expanded ? ' sw-fullscreen' : ''}`}>
    <div className="sw-toolbar">
      <FileIdentity title={title} summary={summary} detail={detail} />
      <div className="sw-actions">
        <Action icon="ask" text={label.ask} skin="sw-primary sw-ask" busy={busy === 'ask'}
          hint={busy === 'ask' ? label.asking : !inputActions?.insertQuote ? label.draft : !canAsk ? label.hint : label.ask}
          disabled={!!busy} aria-disabled={!canAsk} onClick={canAsk ? ask : undefined} />
        {!expanded && move && <Action icon={side ? 'back' : 'sidebar'} text={side ? label.back : label.right}
          skin="sw-move" busy={busy === 'move'} disabled={!!busy}
          onClick={() => void run('move', () => move(side ? 'inline' : 'sidebar'))} />}
        <Action icon={expanded ? 'close' : 'expand'} text={expanded ? label.close : label.expand}
          compact skin="sw-expand" onClick={toggle} aria-pressed={expanded} disabled={busy === 'move'} />
      </div>
    </div>
    <div className="sw-viewport">
      <iframe ref={frame} title={`${label.title} · ${title}`} sandbox="allow-scripts" allow="clipboard-write *" referrerPolicy="no-referrer" />
      <Feedback notice={notice} dismiss={setNotice} />
    </div>
  </section>
}

function LoadedFrame({ owner, viewerId, layout, inputActions, move }) {
  const [revision, setRevision] = useState(0)
  const setup = useSetup(owner, 'setup', viewerId, revision)
  return setup?.value ? <WorkbenchFrame owner={owner} layout={layout} inputActions={inputActions} setup={setup.value} failed={setup.failed} move={move} />
    : <Pending error={setup?.error} retry={() => setRevision(revision + 1)} />
}

function Preview({ sessionId, resourceAddress, content, inputActions }) {
  const setup = useSetup(sessionId, 'preview', resourceAddress, content.revision)
  useEffect(() => {
    if (setup?.value) content.loaded(setup.value.version)
    else if (setup?.error) content.failed()
  }, [setup, content.loaded, content.failed])
  return setup?.value ? <WorkbenchFrame owner={sessionId} layout="sidebar" inputActions={inputActions} setup={setup.value} failed={setup.failed} />
    : <Pending error={setup?.error} retry={content.reload} />
}

function NativePreview(props) {
  return props.content.kind === 'renderer' ? <Preview {...props} /> : null
}

function ChatCard({ sessionId, node, inputActions, navigation }) {
  const opened = useRef(null)
  const { id, title, placement, placementRevision } = node.data
  const priorPlacementRevision = useRef(placementRevision)
  useEffect(() => {
    if (placementRevision !== priorPlacementRevision.current) {
      priorPlacementRevision.current = placementRevision
      place(sessionId, id, placement)
      if (placement === 'inline') navigation.close(id)
    }
  }, [id, navigation, placement, placementRevision, sessionId])
  const [revision, setRevision] = useState(0)
  const setup = useSetup(sessionId, 'setup', id, revision)
  const storedPlacement = setup?.value?.scene.placement ?? placement
  const current = useSyncExternalStore(subscribe, () => placements.get(`${sessionId}:${id}`) ?? storedPlacement)
  useEffect(() => {
    if (!setup?.value || current !== 'sidebar') {
      opened.current = null
      return
    }
    const key = sessionId + ':' + id
    if (opened.current !== key) {
      opened.current = key
      navigation.open(id)
    }
  }, [current, id, navigation, setup, sessionId])
  async function move(target) {
    await request(sessionId, 'placement', { viewerId: id, placement: target })
    place(sessionId, id, target)
    if (target === 'inline') navigation.close(id)
  }
  if (!setup?.value) return <Pending error={setup?.error} retry={() => setRevision(revision + 1)} />
  if (current === 'inline') return <WorkbenchFrame key={id} owner={sessionId} layout="inline"
    inputActions={inputActions} setup={setup.value} failed={setup.failed} move={move} />
  return <SidebarLink title={title} open={() => navigation.open(id)} move={() => move('inline')} />
}

function Sidebar({ sessionId, useTabInfo, inputActions, navigation }) {
  const { tab } = useTabInfo()
  const id = tab.contentId.startsWith(FRAME_ADDRESS) ? tab.contentId.slice(FRAME_ADDRESS.length) : null
  if (!isViewerId(id) || !tab.visible) return null
  async function move(target) {
    await request(sessionId, 'placement', { viewerId: id, placement: target })
    place(sessionId, id, target)
    navigation.close(id)
  }
  return <LoadedFrame owner={sessionId} viewerId={id} layout="sidebar" inputActions={inputActions} move={move} />
}

export const inject = ['slots', 'documentPreviews', 'sidebarRight', 'sidebarRightTabs', 'uiConversation']

export function apply(ctx) {
  function navigation(sessionId) {
    return {
      open: id => ctx.sidebarRight.openResourceIn(sessionId, FRAME_ADDRESS + id),
      close: id => {
        const tab = ctx.sidebarRight.openTabs.getSnapshot().find(item => item.sessionId === sessionId && item.contentId === FRAME_ADDRESS + id)
        if (tab) ctx.sidebarRight.closeIn(sessionId, tab.tabId)
      },
    }
  }

  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.dshPlugin = PLUGIN_ID
    style.textContent = css
    document.head.append(style)
    return () => { style.remove(); placements.clear(); subscribers.clear() }
  })
  ctx.effect(() => ctx.documentPreviews.register({
    id: PLUGIN_ID, extensions: EXTENSIONS, binaryExtensions: BINARY_EXTENSIONS,
    title: () => label.title, loading: 'renderer',
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: PLUGIN_ID,
  }, NativePreview)))
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: PLUGIN_ID, kind: PLUGIN_ID, patterns: [`${FRAME_ADDRESS}*`],
    canOpen: address => address.startsWith(FRAME_ADDRESS) && isViewerId(address.slice(FRAME_ADDRESS.length)),
    title: () => label.title,
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: PLUGIN_ID, inject: owner => ({ navigation: navigation(owner) }),
  }, Sidebar)))
  ctx.effect(() => ctx.uiConversation.events.register(workbenchScene))
  ctx.effect(() => ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: PLUGIN_ID, inject: owner => ({ navigation: navigation(owner) }),
  }, ChatCard)))
}
