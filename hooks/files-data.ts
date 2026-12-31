// The Files tab's data: folder listings, the find field's query and ranking, a file's text cut to draw; no `$`.

export type TreeEntry = { name: string; kind: 'file' | 'dir' | 'other' }
// One folder as last read, folders before files.
export type Listing = { entries: TreeEntry[]; more: number; error?: string }
// An open file; `from` is the first line drawn. `note` stands in for the text (binary, unreadable, loading).
export type OpenFile = { path: string; lines: string[]; from: number; note: string; isCut: boolean; mtimeMs: number; size: number }

// Rows drawn per folder; the rest are counted as `more`.
export const MAX_ENTRIES = 500
export const MAX_OPEN_FILES = 6
export const MAX_RESULTS = 50
// Bytes read of one file.
export const MAX_BYTES = 2 * 1024 * 1024
// Lines and characters drawn at once; the host draws 100,000 characters of code in one tree.
export const MAX_LINES = 2000
export const MAX_CHARS = 90000

const HIDDEN = new Set(['.git', '.DS_Store'])

export const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')
export const joinPath = (dir: string, name: string) => (dir ? `${dir.replace(/\/$/, '')}/${name}` : name)

// Every folder above `path`, outermost first.
export const ancestorsOf = (path: string) => {
  const parts = path.split('/').slice(0, -1)

  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

// `Code` takes no control character but tab and newline; one shows as U+FFFD, so the file's oddity stays seen.
export const drawable = (text: string) => text.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '\ufffd')
// A file name on one row.
export const printable = (name: string) => drawable(name).replace(/[\t\n]/g, '\ufffd')

export const toListing = (entries: readonly TreeEntry[]): Listing => {
  const sorted = entries
    .filter(e => !HIDDEN.has(e.name))
    .map(({ name, kind }) => ({ name, kind }))
    .sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name))

  return { entries: sorted.slice(0, MAX_ENTRIES), more: Math.max(0, sorted.length - MAX_ENTRIES) }
}

// `name`, `name:120` or `:120`, as an editor's quick open reads it.
export const parseQuery = (text: string): { name: string; line?: number } => {
  const m = /^(.*?):(\d+)$/.exec(text.trim())

  return m ? { name: (m[1] ?? '').trim(), line: Math.max(1, Number(m[2])) } : { name: text.trim() }
}

const isSubsequence = (needle: string, text: string) => {
  let at = 0
  for (const ch of text) if (ch === needle[at]) at += 1

  return at >= needle.length
}

// Best first: the file name itself, its start, inside it, inside the path, then the letters in order
// anywhere in the path; a shorter path wins a tie.
export const matchFiles = (paths: readonly string[], name: string): string[] => {
  const q = name.toLowerCase()
  if (!q) return []
  const hits: { path: string; rank: number }[] = []
  for (const path of paths) {
    const low = path.toLowerCase()
    const base = low.slice(low.lastIndexOf('/') + 1)
    const rank = base === q ? 0 : base.startsWith(q) ? 1 : base.includes(q) ? 2 : low.includes(q) ? 3 : isSubsequence(q, low) ? 4 : -1
    if (rank >= 0) hits.push({ path, rank })
  }

  return hits
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, MAX_RESULTS)
    .map(h => h.path)
}

// `git ls-files -z` or `find -print0` under `prefix`. The last piece is dropped: empty, or a path the output
// limit cut. An entry ending in `/` is a nested repo, listed on its own.
export const parsePaths = (out: string, prefix = '') =>
  out
    .split('\0')
    .slice(0, -1)
    .filter(p => p && !p.endsWith('/'))
    .map(p => joinPath(prefix, p))

// A file's text as lines, or why there is none. A cut read loses its last line, likely incomplete.
export const toLines = (raw: string, isCut: boolean): { lines: string[]; note: string } => {
  if (raw === '') return { lines: [], note: 'empty file' }
  if (raw.slice(0, 8000).includes('\0')) return { lines: [], note: 'binary file' }
  const lines = drawable(raw).replace(/\n$/, '').split('\n')

  return { lines: isCut && lines.length > 1 ? lines.slice(0, -1) : lines, note: '' }
}

// The lines drawn from line `from` (1-based) on, within the line and character limits; one line longer than
// the limit is cut.
export const windowOf = (lines: readonly string[], from: number): { source: string; from: number; to: number } => {
  const start = Math.max(1, Math.min(from, lines.length))
  const drawn: string[] = []
  let chars = 0
  for (const line of lines.slice(start - 1, start - 1 + MAX_LINES)) {
    if (chars + line.length + 1 > MAX_CHARS) {
      if (drawn.length === 0) drawn.push(line.slice(0, MAX_CHARS))
      break
    }
    drawn.push(line)
    chars += line.length + 1
  }

  return { source: drawn.join('\n'), from: start, to: start + drawn.length - 1 }
}
