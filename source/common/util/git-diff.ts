export interface DiffRow {
  kind: 'meta'|'context'|'change'
  left: string
  right: string
  oldLine?: number
  newLine?: number
}

/** Parse a unified source patch for presentation only; never interpret its text as HTML. */
export function splitGitDiff (patch: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldLine = 0, newLine = 0, hunk = patch.startsWith('+') && !patch.startsWith('+++')
  if (hunk) {newLine = 1}
  const removed: string[] = [], added: string[] = []
  const flush = (): void => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ kind: 'change', left: removed[i] ?? '', right: added[i] ?? '',
        oldLine: i < removed.length ? oldLine++ : undefined, newLine: i < added.length ? newLine++ : undefined })
    }
    removed.length = 0; added.length = 0
  }
  for (const line of patch.split('\n')) {
    if (rows.length + Math.max(removed.length, added.length) >= 10001) {break}
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header !== null) {
      flush(); oldLine = Number(header[1]); newLine = Number(header[2]); hunk = true
      rows.push({ kind: 'meta', left: line, right: '' }); continue
    }
    if (line.startsWith('diff --git ')) {flush(); hunk = false}
    if (hunk && line.startsWith('-')) {removed.push(line.slice(1)); continue}
    if (hunk && line.startsWith('+')) {added.push(line.slice(1)); continue}
    flush()
    rows.push(hunk && line.startsWith(' ')
      ? { kind: 'context', left: line.slice(1), right: line.slice(1), oldLine: oldLine++, newLine: newLine++ }
      : { kind: 'meta', left: line, right: '' })
  }
  flush()
  return rows
}

/** Common word-token edges stay unmarked; the changed middle is emphasized. Bounded linear work. */
export function changedWords (text: string, other: string): Array<{ text: string, changed: boolean }> {
  if (text.length > 10000 || other.length > 10000) {return [{ text, changed: text !== other }]}
  const words = (value: string): string[] => value.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []
  const a = words(text), b = words(other)
  let prefix = 0, suffix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {prefix++}
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {suffix++}
  return [{ text: a.slice(0, prefix).join(''), changed: false },
    { text: a.slice(prefix, a.length - suffix).join(''), changed: true },
    { text: suffix === 0 ? '' : a.slice(-suffix).join(''), changed: false }]
}

export function gitVisibleRange (count: number, scroll: number, height: number, rowHeight: number): { start: number, end: number } {
  const start = Math.max(0, Math.min(count, Math.floor(scroll / rowHeight) - 8))
  return { start, end: Math.min(count, start + Math.ceil(height / rowHeight) + 16) }
}
