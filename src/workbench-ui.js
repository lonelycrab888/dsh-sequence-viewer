// The frame only reports display metadata. Ask re-reads the authoritative
// selection and its revision from the owning viewer at the moment of the click.
export function normalizeSummary(value) {
  if (!value || !Number.isSafeInteger(value.length) || value.length < 1) return null
  const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0
  const common = { length: value.length, selected: value.selected === true }
  if (value.mode === 'alignment') return { ...common, mode: value.mode, rows: count(value.rows) }
  if (value.mode !== 'sequence') return null
  return {
    ...common, mode: value.mode, features: count(value.features),
    molecule: ['dna', 'rna', 'protein'].includes(value.molecule) ? value.molecule : '',
  }
}

export function fileType(title) {
  const ext = title.replace(/\.(?:gz|bgz|bgzf)$/i, '').split('.').at(-1).toLowerCase()
  if (['gb', 'gbk', 'genbank', 'gbff'].includes(ext)) return 'GenBank'
  if (['fa', 'faa', 'fas', 'fasta', 'ffn', 'fna', 'frn', 'mfa'].includes(ext)) return 'FASTA'
  if (['fq', 'fastq'].includes(ext)) return 'FASTQ'
  if (['afa', 'afasta', 'aln-fasta'].includes(ext)) return 'Aligned FASTA'
  if (['sto', 'stk', 'stockholm'].includes(ext)) return 'Stockholm'
  if (['emb', 'embl'].includes(ext)) return 'EMBL'
  if (['aln', 'clustal', 'clw'].includes(ext)) return 'CLUSTAL'
  if (['nex', 'nexus'].includes(ext)) return 'NEXUS'
  if (['phy', 'phylip'].includes(ext)) return 'PHYLIP'
  if (['ab1', 'abi'].includes(ext)) return 'ABIF'
  if (ext === 'dna') return 'SnapGene'
  return title.includes('.') && /^[a-z0-9]{1,10}$/.test(ext) ? ext.toUpperCase() : ''
}

export function describeFile(title, summary, zh) {
  const parts = [fileType(title)]
  if (summary) {
    const number = n => n.toLocaleString(zh ? 'zh-CN' : 'en-US')
    if (summary.mode === 'alignment') {
      if (summary.rows) parts.push(number(summary.rows) + (zh ? ' 条序列' : summary.rows === 1 ? ' sequence' : ' sequences'))
      parts.push(number(summary.length) + (zh ? ' 列' : summary.length === 1 ? ' column' : ' columns'))
    } else {
      const unit = { dna: 'bp', rna: 'nt', protein: 'aa' }[summary.molecule]
      parts.push(number(summary.length) + (unit ? ' ' + unit : zh ? ' 个残基' : summary.length === 1 ? ' residue' : ' residues'))
      if (summary.features) parts.push(zh ? number(summary.features) + ' 条注释'
        : number(summary.features) + (summary.features === 1 ? ' feature' : ' features'))
    }
  }
  return parts.filter(Boolean).join('  ·  ')
}

export function describeTarget(target, zh) {
  const { kind, start, end, startColumn, endColumn, length, rowCount } = target
  const range = (a, b) => a === b ? String(a) : a + '–' + b
  if (kind === 'alignment-columns' && startColumn && endColumn) {
    return zh ? '第 ' + range(startColumn, endColumn) + ' 列'
      : (startColumn === endColumn ? 'column ' : 'columns ') + range(startColumn, endColumn)
  }
  if (kind === 'alignment-rows' && rowCount) return rowCount + (zh ? ' 行' : rowCount === 1 ? ' row' : ' rows')
  if (target.discontinuous || target.wraparound) return length ? length + (zh ? ' 个残基' : length === 1 ? ' residue' : ' residues') : ''
  if (start && end) return (zh ? '位置 ' : start === end ? 'position ' : 'positions ') + range(start, end)
  return ''
}
