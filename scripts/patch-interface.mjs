import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { patchLabels } from './viewer-labels.mjs'

// Use the pinned renderer's React runtime and state setters. The surrounding
// iframe retains its original sandbox and its authenticated RPC transport.
export async function compileInterface() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/viewer-ui.jsx', import.meta.url))],
    write: false, bundle: true, target: 'es2022', format: 'iife', globalName: 'dshView',
    jsxFactory: 'Y.createElement', jsxFragment: 'Y.Fragment',
  })
  return outputFiles[0].text
}

export function patchInterface(source, replaceOnce, replaceBlock) {
  // DSH embeds a real workbench in chat. The stock preview sets inert on
  // the entire content and offers only a second "Open viewer" button.
  let text = replaceOnce(source, 'b=r?.mode===`inline`,[x]', 'b=!1,[x]')
  text = replaceBlock(text, 'function Xse(', 'var Zse=', header => {
    header = replaceOnce(header, 'p=i?.mode===`inline`', 'p=!1')
    header = replaceOnce(header, '(gne,{density:`compact`,label:`Sequence viewer`,',
      '(dshView.Header,{mode:s,openPanel:h,label:`Sequence viewer`,')
    header = replaceBlock(header, 'trailing:[...i?[{id:`presentation`', '...p?[]:[{id:`actions`', () => 'trailing:[')
    header = replaceOnce(header, 'children:a??`Biological sequence`', 'children:dshView.t("Source","来源")')
    header = replaceOnce(header, 'children:`Source details`', 'children:a??dshView.t("Source details","来源详情")')
    header = replaceOnce(header, 'children:u?`Hide controls`:`Show controls`', 'children:dshView.t("Tools","工具")')
    return header
  })

  // Only the visible mode publishes metadata. Keep coordinates, revision
  // validation and draft insertion on the host side.
  text = replaceOnce(text, '(0,Q.jsx)(fpe,{document:A})',
    '(0,Q.jsx)(dshView.Summary,{mode:"sequence",length:V.length,molecule:V.molecule,features:V.features.length,selected:L!=null||F!=null}),(0,Q.jsx)(fpe,{document:A})')
  text = replaceOnce(text, '(0,Q.jsxs)(`div`,{className:`bio-msa-summary`,children:[',
    '(0,Q.jsx)(dshView.Summary,{mode:"alignment",length:D.alignedLength,rows:D.rows.length,selected:ze!=null||T.selectedRows.length>0}),(0,Q.jsxs)(`div`,{className:`bio-msa-summary`,children:[')
  text = replaceOnce(text, 'function Lpe({focusCoordinate:e,', 'function Lpe({dshOptions,focusCoordinate:e,')
  text = replaceOnce(text, '(0,Q.jsx)(Lpe,{focusCoordinate:',
    '(0,Q.jsx)(Lpe,{dshOptions:{clear:tn,ranges:L==null?[]:pG(L),toggleFeatures:()=>Ce(e=>!e),changeWidth:e=>{ge(e===0),e>0&&me(e)}},focusCoordinate:')
  text = replaceBlock(text, '(0,Q.jsxs)(`div`,{className:`bio-sequence-detail-heading`',
    '(0,Q.jsxs)(`div`,{"aria-label":`Wrapped sequence view`', () =>
      '(0,Q.jsx)(dshView.GridTools,{...dshOptions,width:b,auto:n,features:l.features.length,showFeatures:p,first:Math.floor(T/N)+1,last:Math.min(k,Math.ceil((T+D)/N))}),')
  text = replaceOnce(text, '"data-primary-pane":Ae', '"data-primary-pane":Ae,"data-dsh-layout":Pe')
  // A one-base highlight can trigger a minimum-width note on pointerdown.
  // Where this is possible, keep the note in the linear overview from the
  // start so the residue under the pointer does not move during a drag.
  text = replaceOnce(text, 'x=m.features.some(({segments:e})=>e.some(b))',
    'x=n===`linear`&&b({start:1,end:1})||m.features.some(({segments:e})=>e.some(b))')
  // Editing a pinned selection mounts an input in place of its token.
  // Select its previous coordinates only once, after React commits the input.
  text = replaceOnce(text, 'O&&j.current&&(j.current=!1,ee.current?.focus())',
    'O&&j.current&&(j.current=!1,ee.current?.focus(),ee.current?.select())')
  text = replaceOnce(text, 'ch + 8rem)', 'ch + var(--dsh-gutters))')
  // The layout probe and both coordinate gutters share one measurement.
  text = replaceOnce(text, '"aria-rowcount":k,className:`bio-sequence-scroller',
    '"aria-rowcount":k,style:{"--dsh-digits":String(l.length).length},className:`bio-sequence-scroller')
  text = replaceOnce(text, 'width:`1ch`,height:`8rem`', 'width:`1ch`,height:`var(--dsh-gutters)`')
  text = replaceOnce(text, '(0,Q.jsx)(`span`,{children:t}),p?.id===e?(0,Q.jsx)(RT,',
    '(0,Q.jsx)(dshView.ToolLabel,{panel:e,label:t}),p?.id===e?(0,Q.jsx)(RT,')
  text = replaceOnce(text, '(0,Q.jsx)(`span`,{children:i}),p?.id===n?(0,Q.jsx)(RT,',
    '(0,Q.jsx)(dshView.ToolLabel,{panel:n,label:i}),p?.id===n?(0,Q.jsx)(RT,')
  // Keep the pane switch in the same row as the other navigation controls.
  text = replaceBlock(text, '(0,Q.jsxs)(`nav`,{"aria-label":`Sequence workspace view`',
    '(0,Q.jsxs)(`div`,{className:`sequence-scientific-layout`', nav => {
      if (!nav.endsWith(',')) throw new Error('Unexpected pane switch layout.')
      return '(0,Lb.createPortal)(' + nav.slice(0, -1) + ',dshView.paneSlot),'
    })
  // Swap the keyboard hint for the current selection in a single fixed row.
  // Inserting another row here would move the matrix during a drag.
  const selection = '(0,Q.jsx)(f1,{pinnedCell:L,range:ze,onClear:qe,onFocus:Yt})'
  text = replaceOnce(text, selection + ',', '')
  text = replaceOnce(text, '(0,Q.jsxs)(`span`,{children:[w.formatNumber(D.rows.length),` sequences ·`,` `,w.formatNumber(D.alignedLength),` columns`]})',
    'L==null&&ze==null?(0,Q.jsx)(`span`,{className:"dsh-msa-guide",children:dshView.t("Drag or press Shift + ← / → to select columns","拖动或按 Shift + ← / → 选择列")}):' + selection)
  text = replaceOnce(text, 'residueClass:Kq(t.symbol,e.displayInterpretation.moleculeType)',
    'residueClass:dshView.residueLabel(Kq(t.symbol,e.displayInterpretation.moleculeType))')
  // Keep the virtual matrix, fixed row labels and metric tracks in sync.
  text = replaceBlock(text, 'function KX({alignedLength:', 'function wZ(', matrix => {
    const gutters = /\b176\b/g
    if (matrix.match(gutters)?.length !== 9) throw new Error('Unexpected alignment label width.')
    return matrix.replace(gutters, 'dshView.labelWidth')
  })
  text = replaceOnce(text, 'style:{backgroundColor:N,...P==null?{}:{color:P},width:t}',
    'style:{backgroundColor:N===gY?"var(--dsh-msa-base)":N===_Y?"var(--dsh-msa-diff)":N,...P==null?{}:{color:N===gY?"var(--dsh-text)":N===_Y?"var(--dsh-msa-ink)":P},width:t}')
  return patchLabels(text, replaceOnce)
}
