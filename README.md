# claude-session-panel

A Claude Code mod that docks a panel to the right of the transcript, with six tabs:

| Tab | Holds |
| --- | --- |
| **Overview** | MODEL (model, effort, context %, 5-hour and 7-day rate limits, cost), GIT (each repo's branch, changes, PR, CI) and SUBAGENTS (each subagent's progress, plus the model and effort new subagents get) |
| **Explain** | Side chats about the session: ask as many follow-up questions as you like; answers are brief and nothing is ever run or changed |
| **Decisions** | The numbered questions (D1, D2, …) the main agent needs you to settle; answer them and submit the answers back |
| **Know** | Notes a side check finds worth knowing during long tasks (a decision you may have missed, a cost, a constraint); off until you turn it on |
| **Changes** | Each repo's uncommitted changes as a folder tree; press a file to read its diff |
| **Files** | The session folder as a tree; find a file by name and read it with colors and line numbers |

It also gives the main agent its working rules: questions go to Decisions, and work goes to subagents only when you decide to delegate it.

## Install

In a Claude Code terminal session:

```
/plugin install session-panel --marketplace NamTranQuoc/claude-session-panel
```

Answer `y` to add the marketplace, then pick the **user** scope. The mod is active at once and in every session after.

From a shell: `claude plugin install session-panel --marketplace NamTranQuoc/claude-session-panel`.

To update: `claude plugin update session-panel`, then `/reload-plugins`.

Requirements:

- `git` on the PATH.
- `gh` signed in (`gh auth login`) for PR and CI. Without it the GIT frame shows `no gh / not on GitHub`.
- A wide terminal. The pane opens by itself from 144 columns (110 once you have opened it and not closed it by hand since); narrower, it waits undrawn. `/panel` shows it at any width: docked beside the transcript in fullscreen from 110 columns, otherwise inline above the prompt.
- Answering in the pane needs a text input: terminal, desktop and VS Code have one; on mobile the pane is read-only.

## Use

- The pane opens by itself when an interactive session starts, on a wide enough terminal (see Requirements). `/panel` closes it when it is drawn, on show or behind another pane's tab; otherwise `/panel` opens it, which places it at any width.
- The tab bar on top switches tabs. `Explain 2`, `Decisions 3`, `Know 1` and `Changes 5` count open chats, open decisions, unanswered notes and changed files.

### Overview

- The MODEL frame shows the model and the effort as two dropdowns. Press one to list its options (models `fable`, `opus`, `sonnet`, `haiku`; efforts `low` to `max`), press an option to pick it, or press the dropdown again to close the list. A pick changes the setting at once, even while Claude is working; the next request uses it. Nothing is posted to the chat and there is no confirm prompt. Switching model mid-session makes the next request re-bill the prompt cache.
- The SUBAGENTS frame has the same two dropdowns for subagents (`inherit` leaves the choice to Claude Code). A pick applies to subagents started after it:
  - A model or effort you ask for in your prompt wins over the pick.
  - Forks always run on the main session's model and effort.
  - The picks are saved: a new session starts with the last ones.
- The GIT frame has a **↻** button. Each repo's row updates as soon as its own answer is in.
- Open Claude in a folder that holds several projects and the git repos show as a folder tree (up to 12, nearest first: the folder itself and two levels below it; `node_modules` is skipped). A session started in your home folder or `/` is not scanned.

### Explain

- **+** opens a chat; **x** closes the selected one and deletes its history. Several chats can be open; each keeps its own history.
- Each question works like `/btw`: it is answered over the main session's latest request (read from the prompt cache, so it is cheap while that cache is warm), with the chat's recent questions and answers (up to 20, and about 6,000 characters, newest kept), in a condensed `/brief` style. Tools are refused, so a chat never acts.
- Under each answer: its tokens (`in`, `cached`, `written`, `out`). When the main session's cache was cold, a warning says how many tokens of its context were re-sent at full price.
- When the main session has been idle as long as its prompt-cache lifetime or more (5 minutes or 1 hour, as Claude Code reports it at a model switch; 1 hour until it does), its cache has likely expired: the first **Ask** only warns how many tokens the question would re-send at full price; ask again to send it.
- Answers come from the main session's model and arrive whole, not streamed.
- `No context yet` means the main session has not sent a request yet, or was cleared.
- `D3` in a question names that decision.

### Decisions

- The main agent adds, changes and removes items with its `decisions` tool. Each has a title, a detail and zero or more options. Subagents cannot change the list.
- Press an item to show its detail, its options (`1.`, `2.`, …) and an answer field, several lines tall so a long answer stays readable. Type an option number, free text, or both: `●` marks an answered item. Enter saves the answer, and the field keeps showing it.
- **Submit** sends every answer, typed or saved, to the main agent as one prompt: each decision quoted whole (title, detail, options) as the assistant wrote it, then `Answer to D3: option 2. your text` (an option goes by its number, never its text). The prompt reads on its own, so it still makes sense after the conversation is compacted. Sent items leave the list; if the prompt is refused, they stay with their answers.
- While the main agent is working, you can still answer and press Submit: the prompt waits in the queue and runs when the turn ends.
- `D3` in your own prompt attaches that decision for the main agent, marked as text the assistant wrote. `D3.js` or `AD3` is not a mention.

### Know

- **[checks off]** / **[checks on]** at the top turns the checks on or off; the choice is saved for the next sessions. Off by default.
- While a check is on and the pane is on show (any of its tabs), a side check runs beside the 7th, 13th, 19th … model request of a turn: one `$.model.fork` over the main session, asked whether there is one thing you should know and likely missed. Most checks find nothing. Turns of 6 requests or fewer are never checked.
- A note shows as `✦ K1  Heads up · <line>`. Press it for its explanation, these quick answers and a reply field:
  - **Understood** / **Knew this already**: the note leaves, and later checks skip that topic.
  - **Not relevant** / **Dismiss**: the note leaves.
  - **Couldn't understand**: the explanation is rewritten in plainer words (one more fork).
  - **Explain**: shown instead when the check wrote no explanation (one more fork).
- Replies work as Decisions' answers. The field is several lines tall; `●` marks a note with a reply. Enter saves the reply, and the field keeps showing it.
- **Submit**, below the list beside `2 replies ready`, sends every reply, typed or saved, to the main agent as one prompt: each note quoted as the check wrote it (`K1 · Heads up · <line>` and its explanation), then `Reply to K1: your text`. Sent notes leave the list, and later checks skip their topics; notes without a reply stay. If the prompt is refused, the notes stay with their replies.
- While the main agent is working, you can still reply and press Submit: the prompt waits in the queue and runs when the turn ends.
- A note stays until you answer it or send a reply; prompts in chat do not drop it.
- At most 3 open notes; at 3, checks stop. One note per turn; a line already offered or known is not offered again.
- Under the toggle: the last check's outcome and its tokens (`in`, `cached`, `written`, `out`).
- Cost: each check reads the main session's cached context and pays the check's rules (about 1,400 tokens, plus up to 100 lines of topics to skip) and its output at full price. On Opus 5.5 that is roughly $0.04-0.07 a check at 100k tokens of context, $0.08-0.11 at 300k: about +10-25% on a long turn. On a Pro or Max plan it counts against the usage limits instead.
- Uninstall Claude Code's built-in *You should know* plugin when using this tab: both would check the same session.

### Working rules for the main agent

The panel adds a fixed section to the system prompt of every session with a terminal (not `-p` or SDK runs, which have no panel):

- Questions that need your choice go to Decisions.
- Submit removes the decisions it answers; one you settle in chat, the main agent removes.
- The main agent implements the work itself by default.
- It splits the work into tasks for subagents only when you decide to delegate it.

### What each field means

- **Effort** is read from the main loop's model requests, so it shows `–` until the first request.
- **ctx** is the last response's input tokens over the model's window.
- **5h / 7d** are the percentages the API last reported, with the time left until the window resets. The API gives no token counts, so none are shown.
- **session** is what the session has cost, as `/cost` totals it, with `i/o`: the input and output tokens of the session's own requests, main loop and subagents (input counts cached and uncached).
- **pane** is what the panel's own requests used (Explain questions, Know checks and explanations): `~$` estimated from list prices (Fable 5.1, Opus 5.5, Sonnet 5.5; another model shows `–`), a cache write at 2x input for a 1-hour cache or 1.25x for 5 minutes (the lifetime Claude Code reports at a model switch; 1 hour until it does), and `i/o` tokens. Decisions makes no request of its own: its tool calls and Submit are part of the session. The two lines keep fixed columns so they compare at a glance, and both start over after `/clear`.
- **PR / CI** come from `gh pr view`. Click the PR text to open the pull request, or the CI text to open its checks page, in your default browser (`open`, falling back to `xdg-open`; only `https://` links). CI is shown only for an open PR; a branch with no PR shows `no PR` and no CI.
- **Subagent tasks** come from the subagent's `TodoWrite` calls: `x/y tasks`, ✓ done, ▶ doing, ○ waiting. A subagent that never calls `TodoWrite` shows only its tool count and last tool call, with tokens, passwords and API keys in it masked.

### Changes

- Every repo the GIT frame lists, with its changed files: staged, unstaged and untracked, each against the last commit (`HEAD`). A row reads `▾ repo  3 files  branch`, then its folders and files. A folder that holds only one folder is shown joined with it (`modules/connectors/infrastructure/`).
- A file's color says its status: yellow modified, green added or untracked, red deleted (struck through) or in conflict, blue renamed or copied.
- Press a repo or folder row to collapse or expand it. **Expand all** and **Collapse all** act on every repo; **↻** reads the changes again.
- Press a file to show its diff in a box above the tree, `●` marking that file. Press the same file again, or **x** on the box, to close it; press another file to show that one instead. While a diff is open the pane widens to the widest the dock allows (45% of the terminal, unless you dragged its width yourself), and narrows back to its usual width when the diff closes or you switch tabs.
- **Path** puts the full path in the chat box at the cursor (in quotes when it holds a space), keeping what you typed; keep typing right after. **Finder** shows the item in Finder without opening it (on Linux, its folder in the file manager). Both appear beside a file or folder row while the pointer is on it, and on the box of an open diff. A deleted file has no **Finder**.
- A diff longer than 3,000 lines is cut at a hunk; a binary file says so. Up to 400 files per repo are listed, the rest counted.
- The list is read when you open the tab, every 10 seconds while it shows, and within 2 seconds after Claude edits a file or runs a shell command. On another tab the count in the tab bar follows Claude's edits, at most every 10 seconds, while the pane is on show.

### Files

A read-only file viewer: nothing here edits a file.

- The session folder as a tree. Press a folder to open or close it; **Collapse all** closes every one. Every file is listed, ignored and hidden ones too, except `.git` and `.DS_Store`. A name's color says its git status, as in Changes.
- Press a file to read it in the tree's place, with syntax colors and line numbers. The pane widens while a file shows (45% of the terminal at most) and narrows back on the tree or another tab.
- Open files line up as tabs above the text, up to 6 (a seventh closes the oldest). `●` marks them in the tree. **≡ Tree** goes back to the tree, opened down to the file you were reading; **x** closes the file on show.
- **Path** and **Finder** work as in Changes: beside a file or folder row while the pointer is on it, and above an open file.
- The field on top finds a file by name: type part of a name or path, press a match or Enter for the first one. `panel.ts:120` opens it at line 120; `:120` alone moves the open file there. Files git ignores are not searched; a folder without git is searched whole, except `node_modules`. The home folder or `/` without git is not searched.
- Only the text scrolls: the field, the tabs and the file's path stay in place.
- A file is drawn 2,000 lines at a time, with buttons for the lines before and after. The first 2 MB of a file is read; a binary file says so.
- While the tab shows, the open folders and the file on show are read again every 5 seconds, so Claude's edits appear by themselves; **↻** reads them at once.

## Refresh

| Data | When |
| --- | --- |
| Agents, model, usage | Every 2 s while Overview shows (local calls, no network); hidden, only agents, while one runs |
| Repo list | When an interactive session starts; when you press **↻** |
| Git status of one repo | 3 s after a `Bash` call runs `git` or `gh` in that repo (repos outside the session folder are skipped) |
| PR and CI of one repo | Same trigger, only for a command that can change them (`git push`, `checkout`, `switch`; `gh pr create`, `merge`, `close`, `reopen`, `ready`, `edit`, `checkout`; `gh run rerun`; `gh workflow run`), at most once a minute per repo, and not for a repo `gh` could not read |
| Everything, every repo | When an interactive session starts; when you press **↻** (no one-minute limit). A `-p` or SDK run reads no git or `gh`. |

There is no polling for git or `gh`; one refresh costs one `gh pr view` per repo it reads. The GIT frame shows how long ago it was read. Press **↻** (or `r` while the pane has focus) for a manual read, for example to see CI after a push.

`git` status is read locally and never runs `git fetch`, so ahead/behind reflects your last fetch.

## Develop

See `CLAUDE.md`. Quick loop:

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```

## License

MIT. See [LICENSE](LICENSE).
