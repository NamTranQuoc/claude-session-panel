import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { pathText } from '../hooks/file-actions'
import { ancestorsOf, matchFiles, MAX_CHARS, MAX_ENTRIES, MAX_LINES, parsePaths, parseQuery, toLines, toListing, windowOf } from '../hooks/files-data'

const PANE = {
  plugin: 'session-panel',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'session-panel',
  props: { bodyColumns: 90 } as never,
  viewport: { columns: 200, rows: 60 } as never,
} as const

test('a folder lists folders first, without .git, capped', () => {
  const file = (name: string) => ({ name, kind: 'file' as const })
  const dir = (name: string) => ({ name, kind: 'dir' as const })
  expect(toListing([file('b.ts'), dir('src'), dir('.git'), file('.DS_Store'), file('a.ts'), dir('docs')]).entries.map(e => e.name)).toEqual(['docs', 'src', 'a.ts', 'b.ts'])
  const many = toListing(Array.from({ length: MAX_ENTRIES + 7 }, (_, i) => file(`f${i}`)))
  expect([many.entries.length, many.more]).toEqual([MAX_ENTRIES, 7])
  expect(ancestorsOf('a/b/c.ts')).toEqual(['a', 'a/b'])
  expect(ancestorsOf('c.ts')).toEqual([])
})

test('the find field reads a name, a line, or both', () => {
  expect(parseQuery(' panel.ts ')).toEqual({ name: 'panel.ts' })
  expect(parseQuery('panel.ts:120')).toEqual({ name: 'panel.ts', line: 120 })
  expect(parseQuery(':0')).toEqual({ name: '', line: 1 })
  expect(parseQuery('a:b')).toEqual({ name: 'a:b' })
})

test('matches rank the name over the path, letters in order last', () => {
  const paths = ['know/index.ts', 'hooks/know-prompt.ts', 'hooks/know.tsx', 'kit/new/ow.ts', 'lib/unknown.ts', 'README.md']
  expect(matchFiles(paths, 'know')).toEqual(['hooks/know.tsx', 'hooks/know-prompt.ts', 'lib/unknown.ts', 'know/index.ts', 'kit/new/ow.ts'])
  expect(matchFiles(paths, 'readme.md')).toEqual(['README.md'])
  expect(matchFiles(paths, '')).toEqual([])
})

test('listed paths take their prefix; a nested repo and a cut last path are dropped', () => {
  expect(parsePaths('a.ts\0src/b.ts\0nested/\0cut/of', 'app')).toEqual(['app/a.ts', 'app/src/b.ts'])
  expect(parsePaths('')).toEqual([])
})

test('a file reads as lines Code can draw; binary and empty files say so', () => {
  expect(toLines('a\r\n\tb\u001b[31m\n', false)).toEqual({ lines: ['a', '\tb\ufffd[31m'], note: '' })
  expect(toLines('a\nb\nhal', true).lines).toEqual(['a', 'b'])
  expect(toLines('\u0089PNG\0', false).note).toBe('binary file')
  expect(toLines('', false).note).toBe('empty file')
})

test('a long file is drawn a window at a time, within the character limit', () => {
  const lines = Array.from({ length: MAX_LINES + 10 }, (_, i) => `l${i + 1}`)
  expect([windowOf(lines, 1).from, windowOf(lines, 1).to]).toEqual([1, MAX_LINES])
  const rest = windowOf(lines, MAX_LINES + 1)
  expect([rest.from, rest.to, rest.source.split('\n')[0]]).toEqual([MAX_LINES + 1, MAX_LINES + 10, `l${MAX_LINES + 1}`])
  expect(windowOf(lines, 99999).from).toBe(MAX_LINES + 10)

  const wide = Array.from({ length: 100 }, () => 'x'.repeat(9999))
  expect(windowOf(wide, 1).to).toBe(9)
  expect(windowOf(['y'.repeat(MAX_CHARS * 2), 'z'], 1)).toEqual({ source: 'y'.repeat(MAX_CHARS), from: 1, to: 1 })
})

// A session folder /w served from memory; `disk` may change as a test runs. With `status`, /w is a git repo
// whose changes it lists. `opened` takes the `open` calls.
const serve = (on: On, disk: Map<string, string>, status = '', opened: string[][] = []) => {
  mock.store(on)
  mock.env(on, { HOME: '/home' })
  const widths: number[] = []
  const none = () => ({ value: undefined }) as never
  on('command.register', none)
  on('tool.register', none)
  on('command.list', () => ({ value: [] }) as never)
  on('config.list', () => ({ value: [] }) as never)
  on('agent.list', () => ({ value: [] }) as never)
  on('session.root', () => ({ value: '/w' }) as never)
  on('ui.panes', () => ({ value: [{ id: 'session-panel', title: 'Session', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.open', ($, e) => {
    widths.push((e as unknown as { columns: number }).columns)

    return { value: { isPlaced: true } } as never
  })
  on('fs.list', ($, e) => {
    const dir = `${(e as unknown as { path: string }).path}/`
    const kinds = new Map<string, 'file' | 'dir'>()
    for (const path of disk.keys()) {
      if (!path.startsWith(dir)) continue
      const [name = '', ...deeper] = path.slice(dir.length).split('/')
      kinds.set(name, deeper.length ? 'dir' : 'file')
    }

    return { value: [...kinds].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) } as never
  })
  on('fs.stat', ($, e) => {
    const text = disk.get((e as unknown as { path: string }).path)
    if (text === undefined) throw new Error('fs.stat failed: ENOENT')

    return { value: { kind: 'file', size: text.length, mtimeMs: 1, isLink: false } } as never
  })
  on('fs.read', ($, e) => ({ value: disk.get((e as unknown as { path: string }).path) ?? '' }) as never)
  on('process.run', ($, e) => {
    const { argv } = e as unknown as { argv: string[] }
    if (argv[0] === 'open') opened.push(argv)
    if (status && argv[0] === 'find') return { value: { exitCode: 0, stdout: '/w/.git\n', stderr: '' } } as never
    if (status && argv.includes('-uall')) return { value: { exitCode: 0, stdout: status, stderr: '' } } as never
    const isLs = argv.includes('ls-files')

    return { value: { exitCode: isLs || argv[0] === 'find' || argv[0] === 'open' ? 0 : 1, stdout: isLs ? [...disk.keys()].map(p => `${p.slice(3)}\0`).join('') : '', stderr: '' } } as never
  })

  return widths
}

test('the tree opens a folder, a file takes its place, and closing it brings the tree back', async ($, on) => {
  const clock = mock.clock(on)
  const disk = new Map([
    ['/w/README.md', '# hi\n'],
    ['/w/src/a.ts', 'const a = 1\n'],
    ['/w/src/ui/b.ts', 'const b = 2\n'],
  ])
  const widths = serve(on, disk)
  const ui = await $.ui.mount(PANE)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never).catch(() => undefined)
  await clock.advance(100)
  await ui.press({ key: 'tab-files' })

  expect(await ui.find({ key: 'dir-src' })).toBeDefined()
  expect(await ui.find({ key: 'file-src/a.ts' })).toBeUndefined()
  await ui.press({ key: 'dir-src' })
  await clock.advance(10)
  await ui.press({ key: 'file-src/a.ts' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Code', text: 'const a = 1' })).toBeDefined()
  expect(await ui.find({ key: 'dir-src' })).toBeUndefined()
  expect(widths[widths.length - 1]).toBe(200)

  // An edit on disk shows by itself.
  disk.set('/w/src/a.ts', 'const a = 100\n')
  await clock.advance(8000)
  expect(await ui.find({ type: 'Code', text: 'const a = 100' })).toBeDefined()

  // Another tab narrows the pane; coming back finds the file still open.
  await ui.press({ key: 'tab-know' })
  expect(widths[widths.length - 1]).toBe(56)
  await ui.press({ key: 'tab-files' })
  expect(widths[widths.length - 1]).toBe(200)
  expect(await ui.find({ type: 'Code', text: 'const a = 100' })).toBeDefined()

  await ui.press({ key: 'files-close' })
  expect(await ui.find({ key: 'file-src/a.ts' })).toBeDefined()
  expect(widths[widths.length - 1]).toBe(56)
  await ui.unmount()
})

test('the find field lists matches, Enter opens the best one at its line', async ($, on) => {
  const clock = mock.clock(on)
  const disk = new Map([
    ['/w/README.md', '# hi\n'],
    ['/w/src/deep/panel.ts', Array.from({ length: 50 }, (_, i) => `line${i + 1}`).join('\n')],
  ])
  serve(on, disk)
  const ui = await $.ui.mount(PANE)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never).catch(() => undefined)
  await clock.advance(100)
  await ui.press({ key: 'tab-files' })

  const field = async () => (await ui.find({ type: 'Input' }))?.key as string
  const first = await field()
  await ui.input({ key: first, text: 'panel', kind: 'change' })
  await clock.advance(10)
  expect(await ui.find({ key: 'find-src/deep/panel.ts' })).toBeDefined()
  expect(await ui.find({ key: 'find-README.md' })).toBeUndefined()

  await ui.input({ key: first, text: 'panel:30' })
  await clock.advance(10)
  expect(await ui.find({ type: 'Code', text: /^line27\n/ })).toBeDefined()
  expect(await ui.find({ key: 'files-prev' })).toBeDefined()
  expect(await field()).not.toBe(first)

  await ui.input({ key: await field(), text: ':1' })
  expect(await ui.find({ type: 'Code', text: /^line1\n/ })).toBeDefined()

  // Back on the tree, it stands open down to the file.
  await ui.press({ key: 'files-tree' })
  expect(await ui.find({ key: 'file-src/deep/panel.ts' })).toBeDefined()
  await ui.unmount()
})

test('a path goes to the chat whole, quoted with a space', () => {
  expect(pathText('/w/src/a.ts')).toBe('/w/src/a.ts')
  expect(pathText('/w/my docs/a.md')).toBe('"/w/my docs/a.md"')
})

test('Path puts the full path at the cursor and Finder shows the file, from a row and from the open file', async ($, on) => {
  const clock = mock.clock(on)
  const ran: string[][] = []
  serve(on, new Map([['/w/src/a.ts', 'const a = 1\n']]), '', ran)
  const filled: { text: string; mode: string }[] = []
  let box = { text: 'look at', cursor: 7 }
  on('prompt.read', () => ({ value: box }) as never)
  on('prompt.fill', ($, e) => {
    const { text, mode } = e as unknown as { text: string; mode: string }
    filled.push({ text, mode })

    return { isFilled: true, ...box } as never
  })
  const ui = await $.ui.mount(PANE)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never).catch(() => undefined)
  await clock.advance(100)
  await ui.press({ key: 'tab-files' })

  await ui.press({ key: 'chat-dir-src' })
  await ui.press({ key: 'finder-dir-src' })
  await ui.press({ key: 'dir-src' })
  await clock.advance(10)
  box = { text: '', cursor: 0 }
  await ui.press({ key: 'file-src/a.ts' })
  await clock.advance(10)
  await ui.press({ key: 'files-chat' })
  await ui.press({ key: 'files-finder' })
  await clock.advance(10)

  expect(filled).toEqual([
    { text: ' /w/src ', mode: 'insert' },
    { text: '/w/src/a.ts ', mode: 'insert' },
  ])
  expect(ran).toEqual([
    ['open', '-R', '/w/src'],
    ['open', '-R', '/w/src/a.ts'],
  ])
  await ui.unmount()
})

test('a changed file has the same actions in the Changes tab; a deleted one has no Finder', async ($, on) => {
  const clock = mock.clock(on)
  const ran: string[][] = []
  serve(on, new Map([['/w/a.ts', 'const a = 1\n']]), ' M a.ts\0 D gone.ts\0', ran)
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
  on('prompt.fill', ($, e) => {
    filled.push((e as unknown as { text: string }).text)

    return { isFilled: true, text: '', cursor: 0 } as never
  })
  const ui = await $.ui.mount(PANE)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never).catch(() => undefined)
  await clock.advance(100)
  await ui.press({ key: 'tab-changes' })
  await clock.advance(4000)

  const keyed = async (prefix: string) => (await ui.findAll({ type: 'Button' })).map(b => String(b.key)).filter(k => k.startsWith(prefix))
  const chats = await keyed('chat-file-')
  expect(chats.length).toBe(2)
  const finders = await keyed('finder-file-')
  expect(finders.length).toBe(1)
  await ui.press({ key: chats[0] as string })
  await ui.press({ key: finders[0] as string })
  await clock.advance(10)
  expect(filled).toEqual(['/w/a.ts '])
  expect(ran).toEqual([['open', '-R', '/w/a.ts']])
  await ui.unmount()
})
