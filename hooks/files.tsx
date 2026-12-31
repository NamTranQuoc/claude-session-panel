import { atom, read } from 'claude-code'
import type { FsStat, On, RenderChildren } from 'claude-code'

import type { SessionPanelTab } from '../types'
import { changedFiles } from './changes'
import { baseName, plural, STATUS_COLOR } from './changes-data'
import { ancestorsOf, joinPath, matchFiles, MAX_BYTES, MAX_LINES, MAX_OPEN_FILES, parentOf, parsePaths, parseQuery, printable, toLines, toListing, windowOf } from './files-data'
import type { Listing, OpenFile, TreeEntry } from './files-data'
import { ACTIONS_WIDTH, reveal, toChat } from './file-actions'
import type { ActionIo } from './file-actions'
import { fit, live, PANE, PANE_OPEN, WIDE_PANE_OPEN } from './shared'

const tab = atom({ plugin: 'session-panel', key: 'tab' } as const, 'overview' as SessionPanelTab)

const TICK_MS = 2000
// While the tab shows, the folders on show and the open file are looked at again this often.
const POLL_MS = 5000
// The find field's file list is read again when a search starts and it is older than this.
const NAMES_MS = 10000
// Lines kept above the one a `:line` jump asks for.
const JUMP_CONTEXT = 3

// What the readers below need of the engine, as closures of the hook that calls them.
type Io = {
  list: (path: string) => Promise<(TreeEntry & { isLink: boolean })[]>
  stat: (path: string) => Promise<FsStat>
  text: (path: string) => Promise<string>
  run: (argv: readonly string[]) => Promise<{ exitCode: number | null; stdout: string }>
}

// The session folder; every path below is relative to it, '' the folder itself.
let root = ''
// The session started in the home folder or `/`: folders open one by one, but no search walks it all.
let isSearchSkipped = false
const listings = new Map<string, Listing>()
const expanded = new Set<string>()
let files: OpenFile[] = []
// The open file on show; '' shows the tree.
let shown = ''
let readAt = 0
let isReading = false

// What the find field holds; `finds` is part of its key, so each search done draws an empty field.
let query = ''
let finds = 0
let names: string[] | undefined
let namesAt = 0
let naming: Promise<void> | undefined

// For the tab bar, which keeps the pane wide while a file shows.
export const isFileShown = () => shown !== ''

const abs = (path: string) => (path ? joinPath(root, path) : root)
const reasonOf = (err: unknown) => (/ENOENT/.test(String(err)) ? 'no longer there' : /EACCES|EPERM/.test(String(err)) ? 'no permission to read it' : String(err))

const readDir = async (io: Io, dir: string) => {
  try {
    const entries = await io.list(abs(dir))
    // A link shows as what it leads to.
    const resolved = await Promise.all(
      entries.map(async e => (e.isLink ? { name: e.name, kind: (await io.stat(abs(joinPath(dir, e.name))).catch(() => undefined))?.kind ?? ('other' as const) } : e)),
    )
    listings.set(dir, toListing(resolved))
  } catch (err) {
    listings.set(dir, { entries: [], more: 0, error: reasonOf(err) })
  }
}

// The folders on show: the session folder, then each expanded one its parent still lists.
const readTree = async (io: Io, dir = ''): Promise<void> => {
  await readDir(io, dir)
  const open = (listings.get(dir)?.entries ?? []).filter(e => e.kind === 'dir' && expanded.has(joinPath(dir, e.name)))
  await Promise.all(open.map(e => readTree(io, joinPath(dir, e.name))))
}

// Reads a file into its open entry; unchanged on disk, it is left as it is. A file closed meanwhile stays
// closed. True when the entry changed.
const readFile = async (io: Io, path: string) => {
  const was = files.find(f => f.path === path)
  if (!was) return false
  let next: Omit<OpenFile, 'path' | 'from'>
  try {
    const { kind, size, mtimeMs } = await io.stat(abs(path))
    if (kind !== 'file') next = { lines: [], note: 'not a regular file', isCut: false, mtimeMs, size }
    else if (mtimeMs === was.mtimeMs && size === was.size) return false
    else next = { ...toLines(await io.text(abs(path)), size > MAX_BYTES), isCut: size > MAX_BYTES, mtimeMs, size }
  } catch (err) {
    next = { lines: [], note: reasonOf(err), isCut: false, mtimeMs: 0, size: 0 }
  }
  const isChanged = JSON.stringify([was.note, was.mtimeMs, was.size]) !== JSON.stringify([next.note, next.mtimeMs, next.size])
  files = files.map(f => (f.path === path ? { ...f, ...next } : f))

  return isChanged
}

// Every file the find field searches: what git tracks or would (ignored files left out) in the session folder
// and each scanned repo; with no git at all, what `find` lists outside `node_modules`.
const readNames = async (io: Io) => {
  const lsFiles = async (dir: string, prefix: string) => {
    const ran = await io.run(['git', '-C', dir, 'ls-files', '-z', '-co', '--exclude-standard']).catch(() => undefined)

    return ran?.exitCode === 0 ? parsePaths(ran.stdout, prefix) : undefined
  }
  const nested = live.repos.filter(r => r.dir !== root)
  const found = await Promise.all([lsFiles(root, ''), ...nested.map(r => lsFiles(r.dir, r.dir.slice(root.length + 1)))])
  let paths = found.flatMap(p => p ?? [])
  if (found.every(p => p === undefined) && !isSearchSkipped) {
    const ran = await io.run(['find', root, '(', '-name', 'node_modules', '-o', '-name', '.git', ')', '-prune', '-o', '-type', 'f', '-print0']).catch(() => undefined)
    paths = parsePaths(ran?.stdout ?? '').map(p => p.slice(root.length + 1))
  }
  names = [...new Set(paths)]
}

// One read at a time; a caller during it waits for the same one.
const loadNames = (io: Io, now: number) => {
  naming ??= readNames(io).finally(() => {
    namesAt = now
    naming = undefined
  })

  return naming
}

// The Files tab: the session folder as a tree that opens folder by folder, a file read in its place with
// colors and line numbers, the open files as tabs, and a field that finds a file by name.
export const registerFiles = (on: On) => {
  let timer: { cancel: () => void } | undefined

  on('session.start', { isInteractive: true }, async ($, e, next) => {
    timer?.cancel()
    const io: Io = {
      list: path => $.fs.list(path),
      stat: path => $.fs.stat(path),
      text: path => $.fs.read(path, { offset: 0, length: MAX_BYTES }),
      run: argv => $.process.run(argv, { timeoutMs: 15000 }),
    }
    const dir = await $.session.root()
    if (dir !== root) {
      root = dir
      listings.clear()
      expanded.clear()
      files = []
      shown = ''
      names = undefined
    }
    isSearchSkipped = root === '/' || root === (await $.env.get('HOME'))

    let wasShown = false
    const tick = async () => {
      if (isReading) return
      isReading = true
      try {
        const isTabShown = (await read($, tab)) === 'files' && (await $.ui.panes()).some(p => p.id === PANE && p.isPlaced && p.isShown)
        const now = await $.clock.now()
        const isDue = isTabShown && (!wasShown || now - readAt >= POLL_MS)
        wasShown = isTabShown
        if (!isDue) return
        readAt = now
        const before = JSON.stringify([...listings])
        await readTree(io)
        const isFileChanged = shown !== '' && (await readFile(io, shown))
        if (isFileChanged || JSON.stringify([...listings]) !== before) $.ui.invalidate('ui.render')
      } catch (err) {
        $.ui.log(`session-panel: files: ${String(err)}`, { to: 'debug' })
      } finally {
        isReading = false
      }
    }
    timer = $.clock.every(TICK_MS, () => void tick())
    // Read once now, so the tab's first draw has the folder.
    void readTree(io).then(() => $.ui.invalidate('ui.render'))

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if ((await read($, tab)) !== 'files') return next(e)
    const ui = $.ui.resolve(e)
    const { Box, Button, Code, Text } = ui
    // Every surface but mobile draws an Input; there the tree alone opens files.
    const Input = 'Input' in ui ? ui.Input : undefined
    const width = Math.max(30, e.props.bodyColumns ?? (e.viewport?.columns ?? 56) - 2)
    const io: Io = {
      list: path => $.fs.list(path),
      stat: path => $.fs.stat(path),
      text: path => $.fs.read(path, { offset: 0, length: MAX_BYTES }),
      run: argv => $.process.run(argv, { timeoutMs: 15000 }),
    }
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
    const redraw = () => $.ui.invalidate('ui.render')
    const toTop = () => void $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
    const rowKey = (path: string) => `file-${printable(path)}`

    const endFind = () => {
      query = ''
      finds += 1
    }
    const openFile = async (path: string, line?: number) => {
      const wasShown = shown !== ''
      endFind()
      if (!files.some(f => f.path === path)) {
        files = [...files, { path, lines: [], from: 1, note: 'loading…', isCut: false, mtimeMs: -1, size: -1 }].slice(-MAX_OPEN_FILES)
      }
      if (line) files = files.map(f => (f.path === path ? { ...f, from: Math.max(1, line - JUMP_CONTEXT) } : f))
      shown = path
      redraw()
      if (!wasShown) void $.ui.open(WIDE_PANE_OPEN)
      toTop()
      // The tree opens down to the file, for the way back.
      const closed = ancestorsOf(path).filter(dir => !expanded.has(dir))
      for (const dir of closed) expanded.add(dir)
      await Promise.all([readFile(io, path), ...closed.map(dir => readDir(io, dir))])
      redraw()
    }
    const showTree = () => {
      const was = shown
      shown = ''
      endFind()
      redraw()
      void $.ui.open(PANE_OPEN)
      if (was) void $.ui.scroll({ in: PANE, to: { key: rowKey(was) }, block: 'center' }).catch(() => undefined)
    }
    // Its neighbour shows next; the last one closed leaves the tree.
    const closeFile = (path: string) => {
      const at = files.findIndex(f => f.path === path)
      files = files.filter(f => f.path !== path)
      const near = files[Math.min(at, files.length - 1)]
      if (near) void openFile(near.path)
      else showTree()
    }
    const goTo = (path: string, from: number) => {
      files = files.map(f => (f.path === path ? { ...f, from } : f))
      redraw()
      toTop()
    }
    const toggleFolder = async (dir: string) => {
      if (expanded.has(dir)) {
        expanded.delete(dir)
        return redraw()
      }
      expanded.add(dir)
      redraw()
      await readTree(io, dir)
      redraw()
    }
    const collapseAll = () => {
      expanded.clear()
      redraw()
    }
    const refresh = async () => {
      names = undefined
      await Promise.all([readTree(io), shown ? readFile(io, shown) : undefined])
      redraw()
    }
    const onQuery = async (value: string) => {
      const isStarting = query === ''
      query = value
      redraw()
      if (!parseQuery(value).name) return
      const now = await $.clock.now()
      if (names && !(isStarting && now - namesAt >= NAMES_MS)) return
      await loadNames(io, now)
      redraw()
    }
    // Enter opens the best match, or with `:120` alone moves the file on show.
    const submit = async (value: string) => {
      const { name, line } = parseQuery(value)
      if (!name) {
        endFind()
        if (line && shown) return goTo(shown, Math.max(1, line - JUMP_CONTEXT))
        return redraw()
      }
      if (!names) await loadNames(io, await $.clock.now())
      const best = matchFiles(names ?? [], name)[0]
      if (best) return openFile(best, line)
      endFind()
      redraw()
      $.ui.toast(`No file matches "${printable(name)}".`)
    }

    const statuses = changedFiles()
    const colorOf = (path: string) => {
      const status = statuses.get(abs(path))

      return status ? STATUS_COLOR[status] : undefined
    }
    const wanted = parseQuery(query)
    const file = files.find(f => f.path === shown)

    // ── the body: matches while a name is typed, else the file, else the tree ──
    const rows: RenderChildren[] = []
    if (wanted.name) {
      const hits = names ? matchFiles(names, wanted.name) : []
      for (const path of hits) {
        const dir = parentOf(path)
        const name = fit(printable(baseName(path)), width - ACTIONS_WIDTH - 2)
        const room = width - ACTIONS_WIDTH - name.length
        rows.push(
          withActions(
            `find-${printable(path)}`,
            abs(path),
            <Button plain key={`find-${printable(path)}`} onPress={() => void openFile(path, wanted.line)}>
              <Text>
                <Text color={colorOf(path)}>{name}</Text>
                <Text dimColor>{dir && room > 6 ? `  ${fit(printable(dir), room - 3)}` : ''}</Text>
              </Text>
            </Button>,
          ),
        )
      }
      if (!names) rows.push(<Text dimColor>reading the file list…</Text>)
      else if (names.length === 0 && isSearchSkipped) rows.push(<Text dimColor>no search in the home folder; open the file from the tree</Text>)
      else if (hits.length === 0) rows.push(<Text dimColor>no file matches (ignored files are not searched)</Text>)
    } else if (file) {
      if (file.note) {
        rows.push(<Text dimColor>{file.note}</Text>)
      } else {
        const { source, from, to } = windowOf(file.lines, file.from)
        if (from > 1) rows.push(<Button key="files-prev" label={`▲ lines before ${from}`} onPress={() => goTo(file.path, Math.max(1, from - MAX_LINES))} />)
        rows.push(<Code source={source} path={file.path} startLine={from} />)
        if (to < file.lines.length) rows.push(<Button key="files-next" label={`▼ lines after ${to}`} onPress={() => goTo(file.path, to + 1)} />)
        else if (file.isCut) rows.push(<Text dimColor>{`… only the first ${MAX_BYTES / 1024 / 1024} MB is read`}</Text>)
      }
    } else {
      const addRows = (dir: string, depth: number) => {
        const indent = '  '.repeat(depth)
        const listing = listings.get(dir)
        if (!listing || listing.error) {
          rows.push(<Text color={listing ? 'error' : undefined} dimColor={!listing}>{fit(`${indent}  ${listing?.error ?? 'reading…'}`, width)}</Text>)
          return
        }
        for (const { name, kind } of listing.entries) {
          const path = joinPath(dir, name)
          const label = fit(printable(name), Math.max(8, width - indent.length - 3 - ACTIONS_WIDTH))
          if (kind === 'dir') {
            const isOpen = expanded.has(path)
            rows.push(
              withActions(
                `dir-${printable(path)}`,
                abs(path),
                <Button plain key={`dir-${printable(path)}`} onPress={() => void toggleFolder(path)}>
                  <Text>
                    <Text dimColor>{`${indent}${isOpen ? '▾ ' : '▸ '}`}</Text>
                    <Text>{`${label}/`}</Text>
                  </Text>
                </Button>,
              ),
            )
            if (isOpen) addRows(path, depth + 1)
          } else {
            const isOpen = files.some(f => f.path === path)
            rows.push(
              withActions(
                rowKey(path),
                abs(path),
                <Button plain key={rowKey(path)} onPress={() => void openFile(path)}>
                  <Text>
                    <Text color="claude">{`${indent}${isOpen ? '● ' : '  '}`}</Text>
                    <Text color={colorOf(path)}>{label}</Text>
                  </Text>
                </Button>,
              ),
            )
          }
        }
        if (listing.more) rows.push(<Text dimColor>{`${indent}  … ${listing.more} more`}</Text>)
      }
      addRows('', 0)
    }

    // ── the header, which stays while the body scrolls ──
    const size = file && !file.note ? `  ${plural(file.lines.length, 'line')}${file.isCut ? '+' : ''}` : ''

    return (
      <Box flexDirection="column">
        {Input ? (
          <Input
            key={`files-find-${finds}`}
            placeholder={file ? 'Find a file, or :line' : 'Find a file (name or name:line)'}
            value=""
            submitLabel="Open"
            onInput={(value: string) => void onQuery(value)}
            onSubmit={(value: string) => void submit(value)}
          />
        ) : null}
        {files.length > 0 ? (
          <Box flexWrap="wrap">
            <Box marginRight={2}>
              <Button plain key="files-tree" onPress={showTree}>
                <Text bold={!file} color={file ? undefined : 'claude'} dimColor={Boolean(file)}>≡ Tree</Text>
              </Button>
            </Box>
            {files.map(f => (
              <Box marginRight={2}>
                <Button plain key={`open-${printable(f.path)}`} onPress={() => void openFile(f.path)}>
                  <Text bold={f === file} color={f === file ? 'claude' : undefined} dimColor={f !== file}>
                    {fit(printable(baseName(f.path)), 24)}
                  </Text>
                </Button>
              </Box>
            ))}
          </Box>
        ) : null}
        <Box justifyContent="space-between">
          {file ? (
            <Text>
              <Text color={colorOf(file.path)}>{fit(printable(file.path), Math.max(8, width - size.length - 34))}</Text>
              <Text dimColor>{size}</Text>
            </Text>
          ) : (
            <Text bold>{fit(printable(baseName(root)), Math.max(8, width - 26))}</Text>
          )}
          <Box>
            {file ? null : <Button key="files-collapse" label="Collapse all" onPress={collapseAll} />}
            {file ? <Button key="files-chat" label="Path" onPress={() => void toChat(actions, abs(file.path))} /> : null}
            {file ? <Button key="files-finder" label="Finder" onPress={() => void reveal(actions, abs(file.path))} /> : null}
            <Button key="files-refresh" label="↻" onPress={() => void refresh()} />
            {file ? <Button key="files-close" label="x" onPress={() => closeFile(file.path)} /> : null}
          </Box>
        </Box>
        <Box flexDirection="column" overflowY="scroll">
          {rows}
        </Box>
      </Box>
    )
  })
}
