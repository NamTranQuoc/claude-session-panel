import { expect, mock, test } from 'claude-code/testing'

import { buildTree, drawablePatch, folderKeys, MAX_PATCH_LINES, parseNumstat, parseStatus, withCounts } from '../hooks/changes-data'

const PANE = {
  plugin: 'session-panel',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'session-panel',
  props: {} as never,
  viewport: { columns: 56, rows: 60, isDocked: true } as never,
} as const

test('porcelain status reads each kind, a rename with its old path', () => {
  const out = [' M src/a.ts', 'A  src/new.ts', ' D gone.md', 'R  lib/to.ts', 'lib/from.ts', '?? notes/todo.txt', 'UU merge.ts', ''].join('\0')
  expect(parseStatus(out)).toEqual([
    { path: 'gone.md', status: 'D' },
    { path: 'lib/to.ts', status: 'R', from: 'lib/from.ts' },
    { path: 'merge.ts', status: '!' },
    { path: 'notes/todo.txt', status: 'U' },
    { path: 'src/a.ts', status: 'M' },
    { path: 'src/new.ts', status: 'A' },
  ])
})

test('numstat counts lines, a rename under its new path, a binary file as binary', () => {
  const out = ['3\t1\tsrc/a.ts', '0\t0\t', 'lib/from.ts', 'lib/to.ts', '-\t-\timg.png', ''].join('\0')
  const counts = parseNumstat(out)
  expect(counts.get('src/a.ts')).toEqual({ added: 3, removed: 1, isBinary: false })
  expect(counts.get('lib/to.ts')).toEqual({ added: 0, removed: 0, isBinary: false })
  expect(counts.get('img.png')?.isBinary).toBe(true)
  expect(withCounts([{ path: 'src/a.ts', status: 'M' }], counts)[0]).toEqual({ path: 'src/a.ts', status: 'M', added: 3, removed: 1, isBinary: false })
})

test('the tree joins single-folder chains and lists folders before files', () => {
  const tree = buildTree([
    { path: 'modules/connectors/infrastructure/aws_session.py', status: 'M' },
    { path: 'README.md', status: 'M' },
    { path: 'src/b.ts', status: 'M' },
    { path: 'src/ui/a.tsx', status: 'A' },
  ])
  expect(tree.count).toBe(4)
  expect(tree.folders.map(f => [f.name, f.key, f.count])).toEqual([
    ['modules/connectors/infrastructure', 'modules/connectors/infrastructure', 1],
    ['src', 'src', 2],
  ])
  expect(tree.files.map(f => f.path)).toEqual(['README.md'])
  const src = tree.folders[1]
  expect(src?.folders.map(f => f.name)).toEqual(['ui'])
  expect(src?.files.map(f => f.path)).toEqual(['src/b.ts'])
  expect(folderKeys(tree)).toEqual(['modules/connectors/infrastructure', 'src', 'src/ui'])
})

test('a patch drops git headers and is cut at a hunk start', () => {
  const head = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n'
  expect(drawablePatch(`${head}@@ -1 +1 @@\n-a\n+b\n`)).toEqual({ source: '@@ -1 +1 @@\n-a\n+b', cut: 0 })
  expect(drawablePatch('Binary files /dev/null and b/img.png differ\n')).toEqual({ source: '', cut: 0 })

  const hunk = (n: number) => [`@@ -${n} +${n} @@`, ...Array.from({ length: 999 }, () => '+x')]
  const long = [...hunk(1), ...hunk(2000), ...hunk(4000), ...hunk(6000)].join('\n')
  const drawn = drawablePatch(long)
  expect(drawn.source.split('\n').length).toBe(3000)
  expect(drawn.cut).toBe(1000)
  expect(drawn.source.split('\n').length).toBeLessThanOrEqual(MAX_PATCH_LINES)
})

test('the Changes tab draws its controls and says when no repo was found', async ($, on) => {
  mock.clock(on)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'tab-changes' })

  for (const key of ['chg-expand', 'chg-collapse', 'chg-refresh']) expect(await ui.find({ key })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no git repository/ })).toBeDefined()
  await ui.unmount()
})
