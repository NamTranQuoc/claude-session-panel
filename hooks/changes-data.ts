// The Changes tab's data: git output parsed into changed files, the folder tree, a patch cut to draw; no `$`.

// `M` modified, `A` added, `D` deleted, `R` renamed, `C` copied, `T` type changed, `U` untracked, `!` conflict.
export type FileStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '!'
export type ChangedFile = { path: string; from?: string; status: FileStatus; added?: number; removed?: number; isBinary?: boolean }
export type RepoChanges = { dir: string; name: string; branch: string; files: ChangedFile[]; more: number; error?: string }

export type FolderNode = { kind: 'folder'; key: string; name: string; count: number; folders: FolderNode[]; files: ChangedFile[] }

// Files listed per repo; the rest are counted as `more`.
export const MAX_FILES = 400
// Patch lines drawn; a longer patch is cut at a hunk's start.
export const MAX_PATCH_LINES = 3000

const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

const statusOf = (xy: string): FileStatus => {
  if (xy === '??') return 'U'
  if (CONFLICTS.has(xy)) return '!'
  const [x = ' ', y = ' '] = xy
  if (x === 'R' || y === 'R') return 'R'
  if (x === 'C' || y === 'C') return 'C'
  if (x === 'D' || y === 'D') return 'D'
  if (x === 'A') return 'A'
  if (x === 'T' || y === 'T') return 'T'

  return 'M'
}

// `git status --porcelain=v1 -z -uall`: `XY path\0`, a rename or copy followed by `from\0`.
export const parseStatus = (out: string): ChangedFile[] => {
  const parts = out.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i] ?? ''
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const file: ChangedFile = { path: entry.slice(3), status: statusOf(xy) }
    if (xy.includes('R') || xy.includes('C')) {
      file.from = parts[i + 1]
      i += 1
    }
    files.push(file)
  }

  return files.sort((a, b) => a.path.localeCompare(b.path))
}

// `git diff HEAD --numstat -z`: `added\tremoved\tpath\0`, a rename `added\tremoved\t\0from\0to\0`; `-` counts
// mark a binary file.
export const parseNumstat = (out: string) => {
  const counts = new Map<string, { added: number; removed: number; isBinary: boolean }>()
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i] ?? '')
    if (!m) continue
    let path = m[3] ?? ''
    if (path === '') {
      path = parts[i + 2] ?? ''
      i += 2
    }
    counts.set(path, { added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]), isBinary: m[1] === '-' })
  }

  return counts
}

export const withCounts = (files: ChangedFile[], counts: ReturnType<typeof parseNumstat>): ChangedFile[] =>
  files.map(f => {
    const c = counts.get(f.path)

    return c ? { ...f, ...c } : f
  })

// A repo's files as folders: a folder holding one folder and no file joins it (`a/b/c`), folders before
// files, each by name. `key` names a folder within its repo, its path from the repo's root.
export const buildTree = (files: readonly ChangedFile[]): FolderNode => {
  const root: FolderNode = { kind: 'folder', key: '', name: '', count: 0, folders: [], files: [] }
  for (const file of files) {
    const segments = file.path.split('/')
    let node = root
    node.count += 1
    for (const segment of segments.slice(0, -1)) {
      const key = node.key ? `${node.key}/${segment}` : segment
      let child = node.folders.find(f => f.key === key)
      if (!child) {
        child = { kind: 'folder', key, name: segment, count: 0, folders: [], files: [] }
        node.folders.push(child)
      }
      child.count += 1
      node = child
    }
    node.files.push(file)
  }

  const compact = (node: FolderNode): FolderNode => {
    let one = node
    while (one.files.length === 0 && one.folders.length === 1) {
      const only = one.folders[0] as FolderNode
      one = { ...only, name: `${one.name}/${only.name}` }
    }
    const sorted = {
      ...one,
      folders: one.folders.map(compact).sort((a, b) => a.name.localeCompare(b.name)),
      files: [...one.files].sort((a, b) => a.path.localeCompare(b.path)),
    }

    return sorted
  }
  const folders = root.folders.map(compact).sort((a, b) => a.name.localeCompare(b.name))

  return { ...root, folders, files: [...root.files].sort((a, b) => a.path.localeCompare(b.path)) }
}

// Every folder key of a tree, for Collapse all.
export const folderKeys = (node: FolderNode): string[] => node.folders.flatMap(f => [f.key, ...folderKeys(f)])

export const baseName = (path: string) => path.split('/').pop() || path

// A patch as `Code format="diff"` draws it: from the first `@@` on (git's file headers dropped), cut at the
// last hunk that starts within MAX_PATCH_LINES. `cut` counts the lines left out; no hunk at all is `''`.
export const drawablePatch = (out: string): { source: string; cut: number } => {
  const lines = out.replace(/\n$/, '').split('\n')
  const first = lines.findIndex(l => l.startsWith('@@'))
  if (first < 0) return { source: '', cut: 0 }
  const hunks = lines.slice(first)
  if (hunks.length <= MAX_PATCH_LINES) return { source: hunks.join('\n'), cut: 0 }
  let end = MAX_PATCH_LINES
  while (end > 0 && !(hunks[end] ?? '').startsWith('@@')) end -= 1
  // One hunk longer than the cap: drawn whole, as a cut hunk would not parse.
  if (end === 0) return { source: hunks.join('\n'), cut: 0 }

  return { source: hunks.slice(0, end).join('\n'), cut: hunks.length - end }
}

export const STATUS_COLOR: Record<FileStatus, string> = {
  M: 'warning',
  A: 'success',
  U: 'success',
  D: 'error',
  R: 'permission',
  C: 'permission',
  T: 'warning',
  '!': 'error',
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
