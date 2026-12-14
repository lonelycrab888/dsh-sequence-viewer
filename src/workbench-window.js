import { useLayoutEffect, useRef, useState } from 'react'

// The iframe is sandboxed and cannot inherit DSH's live theme.
export function observeTheme(element, onChange) {
  const query = matchMedia('(prefers-color-scheme: dark)')
  let current
  function update() {
    const scheme = getComputedStyle(element).colorScheme.trim()
    const theme = (scheme === 'dark' || (scheme !== 'light' && query.matches)) ? 'dark' : 'light'
    if (current !== theme) {
      current = theme
      onChange(theme)
    }
  }
  const observer = new MutationObserver(update)
  for (const node of [document.documentElement, document.body]) {
    observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme'] })
  }
  query.addEventListener('change', update)
  update()
  return () => {
    observer.disconnect()
    query.removeEventListener('change', update)
  }
}

// Keep the same browsing context when expanding. Moving the iframe to a
// portal would reload it and discard any selection or uncommitted view state.
export function useExpandedView(shell, frame) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef(null)
  useLayoutEffect(() => {
    const node = shell.current
    if (!expanded) {
      if (!trigger.current) return
      trigger.current = null
      // The host can reconcile the button row and the browser can restore
      // iframe focus when a popover closes. Wait until both have finished.
      const focus = requestAnimationFrame(() => {
        if (node.contains(document.activeElement) || document.activeElement === document.body) {
          node.querySelector('.sw-expand')?.focus({ preventScroll: true })
        }
      })
      return () => cancelAnimationFrame(focus)
    }
    if (node.showPopover) {
      node.setAttribute('popover', 'manual')
      node.showPopover()
    }
    const onKey = event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        setExpanded(false)
      }
    }
    const onToggle = event => {
      if (event.newState === 'closed' && !node.matches(':popover-open')) setExpanded(false)
    }
    window.addEventListener('keydown', onKey, true)
    node.addEventListener('toggle', onToggle)
    const notify = value => frame.current?.contentWindow?.postMessage({
      jsonrpc: '2.0', method: 'dsh/expanded', params: { expanded: value },
    }, '*')
    notify(true)
    node.querySelector('.sw-expand')?.focus({ preventScroll: true })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      node.removeEventListener('toggle', onToggle)
      if (node.hasAttribute('popover')) {
        node.hidePopover()
        node.removeAttribute('popover')
      }
      notify(false)
    }
  }, [expanded, shell, frame])
  function toggle(event) {
    if (!expanded) trigger.current = event.currentTarget
    setExpanded(!expanded)
  }
  return { expanded, toggle, setExpanded }
}
