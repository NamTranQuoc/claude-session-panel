import { atom, read } from 'claude-code'
import type { On, RenderChildren } from 'claude-code'

import type { SessionPanelTab } from '../types'
import { baseName, buildTree, drawablePatch, folderKeys, MAX_FILES, parseNumstat, parseStatus, plural, STATUS_COLOR, withCounts } from './changes-data'
import type { ChangedFile, FileStatus, FolderNode, RepoChanges } from './changes-data'
import { ACTIONS_WIDTH, reveal, toChat } from './file-actions'
import type { ActionIo } from './file-actions'
import type { Repo } from './overview-data'
import { fit, live, PANE, PANE_OPEN, WIDE_PANE_OPEN } from './shared'

const tab = atom({ plugin: 'session-panel', key: 'tab' } as const, 'overview' as SessionPanelTab)

const TICK_MS = 2000
// While the tab shows, a re-read at least this often (edits made outside the session).
const POLL_MS = 10000
// Off the tab, a tool call's changes are read at most this often (the tab bar's count).
const HIDDEN_GAP_MS = 10000
const GIT_OPTS = ['--no-color', '--no-ext-diff', '--no-textconv']

type Ran = { exitCode: number | null; stdout: string; stderr: string }
type Run = (argv: readonly string[]) => Promise<Ran>
type Diff = { isLoading: boolean; source: string; cut: number; note: string }

let repos: RepoChanges[] = []
let readAt = 0
let isReading = false
// Repo dirs and `<dir>\0<folder key>` the person collapsed; everything else is expanded.
const collapsed = new Set<string>()
let open: { dir: string; file: ChangedFile } | undefined
let diff: Diff | undefined

const fileKey = (dir: string, path: string) => `${dir}\0${path}`
const firstLine = (text: string) => text.split('\n').find(Boolean) ?? ''

// The tab bar's count.
export const changedCount = () => repos.reduce((n, r) => n + r.files.length + r.more, 0)

// Each changed file's status by absolute path, for the Files tab's colors.
export const changedFiles = () => new Map<string, FileStatus>(repos.flatMap(r => r.files.map(f => [`${r.dir}/${f.path}`, f.status] as const)))

// Leaving the tab drops the open diff; true when one was open, so the caller narrows the pane back.
export const dropDiff = () => {
  const wasOpen = open !== undefined
  open = undefined
  diff = undefined

  return wasOpen
}

const readRepo = async (run: Run, repo: Repo): Promise<RepoChanges> => {
  const base: RepoChanges = { dir: repo.dir, name: repo.name, branch: repo.branch, files: [], more: 0 }
  const status = await run(['git', '-C', repo.dir, 'status', '--porcelain=v1', '-z', '-uall'])
  if (status.exitCode !== 0) return { ...base, error: firstLine(status.stderr) || 'git status failed' }
  let files = parseStatus(status.stdout)
  if (files.length === 0) return base
  // No HEAD yet (a repo with no commit): files without counts.
  const numstat = await run(['git', '-C', repo.dir, 'diff', 'HEAD', '--numstat', '-z', '-M', ...GIT_OPTS]).catch(() => undefined)
  if (numstat?.exitCode === 0) files = withCounts(files, parseNumstat(numstat.stdout))

  return { ...base, files: files.slice(0, MAX_FILES), more: Math.max(0, files.length - MAX_FILES) }
}

// Every scanned repo's changes, each read on its own so one that fails does not stop the rest.
const readAll = async (run: Run, now: number) => {
  if (isReading) return
  isReading = true
  live.isChangesStale = false
  try {
    const next: RepoChanges[] = []
    for (const repo of live.repos) {
      next.push(await readRepo(run, repo).catch(err => ({ dir: repo.dir, name: repo.name, branch: repo.branch, files: [], more: 0, error: String(err) })))
    }
    repos = next
    readAt = now
  } finally {
    isReading = false
  }
}

// The open file's patch against HEAD; an untracked file against nothing.
const readPatch = async (run: Run, dir: string, file: ChangedFile): Promise<Diff> => {
  const vsNothing = ['git', '-C', dir, 'diff', '--no-index', ...GIT_OPTS, '--', '/dev/null', file.path]
  let ran = file.status === 'U' ? await run(vsNothing) : await run(['git', '-C', dir, 'diff', 'HEAD', '-M', ...GIT_OPTS, '--', ...(file.from ? [file.from] : []), file.path])
  // `--no-index` exits 1 when the files differ; a repo with no commit has no HEAD to compare with.
  if (file.status !== 'U' && ran.exitCode !== 0 && ran.exitCode !== 1) ran = await run(vsNothing)
  if (ran.exitCode !== 0 && ran.exitCode !== 1) return { isLoading: false, source: '', cut: 0, note: firstLine(ran.stderr) || 'git diff failed' }
  const { source, cut } = drawablePatch(ran.stdout)
  const note = source ? '' : file.isBinary || /^Binary files /m.test(ran.stdout) ? 'binary file' : file.status === 'D' ? 'deleted, nothing to show' : 'no line changes (mode or rename only)'

  return { isLoading: false, source, cut, note }
}

// The Changes tab: each scanned repo's changed files as a folder tree; a file pressed shows its diff above it.
export const registerChanges = (on: On) => {
  let timer: { cancel: () => void } | undefined

  // Interactive sessions only, as the Overview's git reads.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    timer?.cancel()
    const run: Run = argv => $.process.run(argv, { timeoutMs: 15000 })
    let wasShown = false
    const tick = async () => {
      try {
        const panes = await $.ui.panes()
        const isPaneShown = panes.some(p => p.id === PANE && p.isPlaced && p.isShown)
        const isTabShown = isPaneShown && (await read($, tab)) === 'changes'
        const now = await $.clock.now()
        const isDue = isTabShown
          ? !wasShown || live.isChangesStale || now - readAt >= POLL_MS
          : isPaneShown && live.isChangesStale && now - readAt >= HIDDEN_GAP_MS
        wasShown = isTabShown
        if (!isDue) return
        const before = JSON.stringify(repos)
        await readAll(run, now)
        if (open) {
          const was = open
          const file = repos.find(r => r.dir === was.dir)?.files.find(f => f.path === was.file.path)
          if (!file) {
            dropDiff()
            void $.ui.open(PANE_OPEN)
          } else {
            open = { dir: was.dir, file }
            const fresh = await readPatch(run, was.dir, file)
            if (open?.file.path === file.path && open.dir === was.dir) diff = fresh
          }
        }
        // The tab redraws after each read (its "ago" label); off it, only the tab bar's count may change.
        if (isTabShown || JSON.stringify(repos) !== before) $.ui.invalidate('ui.render')
      } catch (err) {
        $.ui.log(`session-panel: changes: ${String(err)}`, { to: 'debug' })
      }
    }
    timer = $.clock.every(TICK_MS, () => void tick())

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if ((await read($, tab)) !== 'changes') return next(e)
    const width = Math.max(30, e.props.bodyColumns ?? (e.viewport?.columns ?? 56) - 2)
    const { Box, Button, Code, Text } = $.ui.resolve(e)
    const run: Run = argv => $.process.run(argv, { timeoutMs: 15000 })

    const actions: ActionIo = {
      box: () => $.prompt.read(),
      insert: text => $.prompt.fill({ text, mode: 'insert' }),
      run: argv => $.process.run(argv, { timeoutMs: 15000 }),
      toast: text => $.ui.toast(text),
    }
    // A row with its two actions beside it while the pointer is on it. A deleted file has nothing to show in Finder.
    const withActions = (id: string, path: string, row: RenderChildren, isGone = false) => (
      <Box key={`row-${id}`}>
        {row}
        <Box display="none" hover={{ display: 'flex' }} marginLeft={2}>
          <Button plain key={`chat-${id}`} label="Path" onPress={() => void toChat(actions, path)} />
          {isGone ? null : (
            <Box marginLeft={1}>
              <Button plain key={`finder-${id}`} label="Finder" onPress={() => void reveal(actions, path)} />
            </Box>
          )}
        </Box>
      </Box>
    )

    const refresh = async () => {
      await readAll(run, await $.clock.now())
      $.ui.invalidate('ui.render')
    }
    const closeDiff = () => {
      dropDiff()
      $.ui.invalidate('ui.render')
      void $.ui.open(PANE_OPEN)
    }
    // The same file again closes its diff; another file takes its place.
    const toggleFile = async (dir: string, file: ChangedFile) => {
      if (open && open.dir === dir && open.file.path === file.path) return closeDiff()
      const wasOpen = open !== undefined
      open = { dir, file }
      diff = { isLoading: true, source: '', cut: 0, note: '' }
      $.ui.invalidate('ui.render')
      if (!wasOpen) void $.ui.open(WIDE_PANE_OPEN)
      void $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
      const fresh = await readPatch(run, dir, file).catch(err => ({ isLoading: false, source: '', cut: 0, note: String(err) }))
      // A press on another file while this one loaded wins.
      if (open?.dir === dir && open.file.path === file.path) {
        diff = fresh
        $.ui.invalidate('ui.render')
      }
    }
    const toggleFolder = (key: string) => {
      if (collapsed.has(key)) collapsed.delete(key)
      else collapsed.add(key)
      $.ui.invalidate('ui.render')
    }
    const trees = repos.map(r => ({ repo: r, tree: buildTree(r.files) }))
    const expandAll = () => {
      collapsed.clear()
      $.ui.invalidate('ui.render')
    }
    const collapseAll = () => {
      for (const { repo, tree } of trees) {
        collapsed.add(repo.dir)
        for (const key of folderKeys(tree)) collapsed.add(`${repo.dir}\0${key}`)
      }
      $.ui.invalidate('ui.render')
    }

    // ── the diff, above the tree ──
    const counts = (f: ChangedFile) =>
      f.added || f.removed ? (
        <Text>
          <Text color="success">{f.added ? ` +${f.added}` : ''}</Text>
          <Text color="error">{f.removed ? ` -${f.removed}` : ''}</Text>
        </Text>
      ) : null
    const openPath = open ? `${open.dir}/${open.file.path}` : ''
    const diffBox = open && diff ? (
      <Box flexDirection="column" borderStyle="round" borderColor="permission" paddingX={1}>
        <Box justifyContent="space-between">
          <Text>
            <Text bold color={STATUS_COLOR[open.file.status]}>{fit(open.file.path, Math.max(8, width - 42))}</Text>
            {counts(open.file)}
          </Text>
          <Box>
            <Button key="diff-chat" label="Path" onPress={() => void toChat(actions, openPath)} />
            {open.file.status === 'D' ? null : <Button key="diff-finder" label="Finder" onPress={() => void reveal(actions, openPath)} />}
            <Button key="diff-close" label="x" onPress={closeDiff} />
          </Box>
        </Box>
        {open.file.from ? <Text dimColor>{fit(`from ${open.file.from}`, width - 4)}</Text> : null}
        {diff.isLoading ? (
          <Text dimColor>loading…</Text>
        ) : diff.source ? (
          <Code source={diff.source} format="diff" path={open.file.path} />
        ) : (
          <Text dimColor>{diff.note}</Text>
        )}
        {diff.cut ? <Text dimColor>{`… ${plural(diff.cut, 'more line')} not shown`}</Text> : null}
      </Box>
    ) : null

    // ── the tree ──
    const rows: RenderChildren[] = []
    const chevron = (isOpen: boolean) => (isOpen ? '▾ ' : '▸ ')
    // A file row is its name alone; its color says its status.
    const fileRow = (dir: string, file: ChangedFile, depth: number, n: number) => {
      const isOpen = open?.dir === dir && open.file.path === file.path
      const indent = '  '.repeat(depth)

      return withActions(
        `file-${n}`,
        `${dir}/${file.path}`,
        <Button plain key={`chg-file-${n}`} onPress={() => void toggleFile(dir, file)}>
          <Text>
            <Text>{indent}</Text>
            <Text color={isOpen ? 'claude' : undefined}>{isOpen ? '● ' : '  '}</Text>
            <Text bold={isOpen} color={STATUS_COLOR[file.status]} strikethrough={file.status === 'D'}>
              {fit(baseName(file.path), Math.max(8, width - indent.length - 2 - ACTIONS_WIDTH))}
            </Text>
          </Text>
        </Button>,
        file.status === 'D',
      )
    }
    let n = 0
    const folderRows = (dir: string, node: FolderNode, depth: number) => {
      for (const folder of node.folders) {
        const key = `${dir}\0${folder.key}`
        const isOpen = !collapsed.has(key)
        const indent = '  '.repeat(depth)
        const count = `  ${plural(folder.count, 'file')}`
        n += 1
        rows.push(
          withActions(`dir-${n}`, `${dir}/${folder.key}`, <Button plain key={`chg-dir-${n}`} onPress={() => toggleFolder(key)}>
            <Text>
              <Text dimColor>{indent}{chevron(isOpen)}</Text>
              <Text>{fit(`${folder.name}/`, Math.max(8, width - indent.length - count.length - 2 - ACTIONS_WIDTH))}</Text>
              <Text dimColor>{count}</Text>
            </Text>
          </Button>),
        )
        if (isOpen) folderRows(dir, folder, depth + 1)
      }
      for (const file of node.files) {
        n += 1
        rows.push(fileRow(dir, file, depth, n))
      }
    }
    for (const { repo, tree } of trees) {
      const isOpen = !collapsed.has(repo.dir)
      const total = repo.files.length + repo.more
      const right = `  ${repo.error ? 'error' : plural(total, 'file')}  `
      n += 1
      rows.push(
        <Button plain key={`chg-repo-${n}`} onPress={() => toggleFolder(repo.dir)}>
          <Text>
            <Text dimColor>{chevron(isOpen)}</Text>
            <Text bold>{fit(repo.name, Math.max(8, width - right.length - repo.branch.length - 2))}</Text>
            <Text dimColor>{right}</Text>
            <Text color="permission">{repo.branch}</Text>
          </Text>
        </Button>,
      )
      if (!isOpen) continue
      if (repo.error) rows.push(<Text color="error">{fit(`  ${repo.error}`, width)}</Text>)
      else if (total === 0) rows.push(<Text dimColor>{'  no changes'}</Text>)
      folderRows(repo.dir, tree, 1)
      if (repo.more) rows.push(<Text dimColor>{`  … ${plural(repo.more, 'more file')}`}</Text>)
    }
    if (live.repos.length === 0) rows.push(<Text dimColor>no git repository under the session folder (or not scanned yet)</Text>)

    const total = changedCount()
    const header = (
      <Box justifyContent="space-between">
        <Text dimColor>
          {readAt ? `${plural(total, 'file')} · ${plural(repos.length, 'repo')}` : 'reading…'}
        </Text>
        <Box>
          <Button key="chg-expand" label="Expand all" onPress={expandAll} />
          <Button key="chg-collapse" label="Collapse all" onPress={collapseAll} />
          <Button key="chg-refresh" label="↻" onPress={() => void refresh()} />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        {diffBox}
        {rows}
      </Box>
    )
  })
}
