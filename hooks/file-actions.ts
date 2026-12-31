// What a file or folder row does besides opening, in the Changes and Files tabs: its full path into the chat box,
// and showing it in Finder. No `$`: the caller's hook passes the engine calls as closures.

export type ActionIo = {
  box: () => Promise<{ text: string; cursor: number }>
  insert: (text: string) => Promise<{ isFilled: boolean }>
  run: (argv: readonly string[]) => Promise<{ exitCode: number | null }>
  toast: (text: string) => void
}

// Columns a row keeps free for its two actions (`  Path Finder`).
export const ACTIONS_WIDTH = 14

// An absolute path as the chat box takes it: quoted when it holds a space, so it reads as one path.
export const pathText = (path: string) => (/\s/.test(path) ? `"${path}"` : path)

// Puts the path at the cursor, apart from the words around it; what was typed stays.
export const toChat = async (io: ActionIo, path: string) => {
  const { text, cursor } = await io.box()
  const lead = cursor > 0 && !/\s/.test(text[cursor - 1] ?? '') ? ' ' : ''
  const { isFilled } = await io.insert(`${lead}${pathText(path)} `)
  if (!isFilled) io.toast("Couldn't reach the chat box. Close the open dialog and try again.")
}

// Finder with the item selected (`open -R` never opens the file itself); without it, the folder that holds it.
export const reveal = async (io: ActionIo, path: string) => {
  const found = await io.run(['open', '-R', path]).catch(() => undefined)
  if (found?.exitCode === 0) return
  const folder = await io.run(['xdg-open', path.split('/').slice(0, -1).join('/') || '/']).catch(() => undefined)
  if (folder?.exitCode !== 0) io.toast("Couldn't show it: the file may be gone.")
}
