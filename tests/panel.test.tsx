import { expect, mock, test } from 'claude-code/testing'

import { repoDirs, repoTree, scanArgs } from '../hooks/overview-data'
import type { Repo } from '../hooks/overview-data'

const PANE = {
  plugin: 'session-panel',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'session-panel',
  props: {} as never,
  viewport: { columns: 56, rows: 40, isDocked: true } as never,
} as const

const repo = (dir: string): Repo => ({ dir, name: dir, branch: 'main', dirty: 0, ahead: 0, behind: 0, hasGh: true })
const drawn = (dirs: string[], root = '/w') => repoTree(dirs.map(repo), root).map(r => `${r.lead}${r.name}`)

test('the pane draws the git, subagent and model frames', async ($, on) => {
  mock.clock(on)
  const ui = await $.ui.mount(PANE)

  for (const title of ['GIT', 'SUBAGENTS', 'MODEL']) {
    expect(await ui.find({ type: 'Text', text: title })).toBeDefined()
  }
  await ui.unmount()
})

test('the scan goes three levels deep and skips node_modules', () => {
  expect(scanArgs('/w').join(' ')).toBe('find /w -maxdepth 3 -name node_modules -prune -o -name .git -print -prune')
  expect(repoDirs('/w/b/x/.git\n/w/.git\n/w/a/.git\n')).toEqual(['/w', '/w/a', '/w/b/x'])
})

test('past the cap the deepest repos go first', () => {
  const deep = Array.from({ length: 12 }, (_, i) => `/w/a/r${i}`)
  const dirs = repoDirs([...deep, '/w/z'].map(d => `${d}/.git`).join('\n'))
  expect(dirs.length).toBe(12)
  expect(dirs).toContain('/w/z')
})

test('the repos draw as a tree, one-entry folders joined', () => {
  expect(drawn(['/w'])).toEqual(['w'])
  expect(drawn(['/w/a', '/w/g/x', '/w/g/y', '/w/h/z'])).toEqual(['w/', '├─ a', '├─ g/', '│  ├─ x', '│  └─ y', '└─ h/z'])
  expect(drawn([])).toEqual([])

  // A repo that holds repos keeps its own lines joined to them.
  const rows = repoTree(['/w', '/w/a', '/w/a/n', '/w/b'].map(repo), '/w')
  expect(rows.map(r => [r.lead, r.rest, r.name])).toEqual([
    ['', '│ ', 'w'],
    ['├─ ', '│  │ ', 'a'],
    ['│  └─ ', '│     ', 'n'],
    ['└─ ', '   ', 'b'],
  ])
})

test('a refresh draws each answer as it lands, a slow gh holding back no other', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  mock.env(on, { HOME: '/home' })
  on('command.register', () => ({ value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('config.list', () => ({ value: [] }) as never)
  on('session.root', () => ({ value: '/w' }) as never)
  on('agent.list', () => ({ value: [] }) as never)
  on('ui.panes', () => ({ value: [] }))
  // A find draws the pane afresh, so what counts is that the panel asked for a redraw by itself.
  let isLanded = false
  let isAsked = false
  on('ui.invalidate', ($, e, next) => {
    if (isLanded) isAsked = true

    return next(e)
  })
  let release = () => {}
  const slow = new Promise<void>(resolve => {
    release = resolve
  })
  on('process.run', async ($, e) => {
    const { argv, init } = e as unknown as { argv: string[]; init?: { cwd?: string } }
    let stdout = ''
    if (argv[0] === 'find') stdout = '/w/a/.git\n/w/g/b/.git\n'
    if (argv[0] === 'git') stdout = `## branch-of-${argv[2]?.split('/').pop()}\n`
    if (argv[0] === 'gh') {
      const isSlow = init?.cwd === '/w/a'
      if (isSlow) await slow
      else isLanded = true
      stdout = JSON.stringify({ number: isSlow ? 1 : 2, title: 't', state: 'OPEN', url: 'https://example.com' })
    }

    return { value: { exitCode: 0, stdout, stderr: '' } } as never
  })
  const ui = await $.ui.mount(PANE)
  await $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true } as never).catch(() => undefined)
  await clock.advance(200)

  expect(isAsked).toBe(true)
  expect(await ui.find({ type: 'Text', text: 'refreshing… ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'branch-of-a' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'branch-of-b' })).toBeDefined()
  expect(await ui.find({ key: 'pr-/w/g/b' })).toBeDefined()
  expect(await ui.find({ key: 'pr-/w/a' })).toBeUndefined()

  release()
  await clock.advance(200)
  expect(await ui.find({ key: 'pr-/w/a' })).toBeDefined()
  await ui.unmount()
})
