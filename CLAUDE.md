# claude-session-panel — maintenance guide

A Claude Code mod (function hooks, not a command-hooks plugin). One hooks module draws a docked `Pane` with six tabs and gives the main agent its working rules. Read `README.md` for what users see; this file is for changing the code.

## Files

- `hooks/hooks.json` — `{ "modules": ["./register.tsx"] }`, one path.
- `hooks/register.tsx` — entry: the tab bar (outermost Pane hook), `session.start` for interactive sessions (`/panel`, the `decisions` tool, opening the pane), `/panel`, `prompt.compose`, `turn.start`, `turn.step`, `turn.complete`; then calls each `registerX(on)`.
- `hooks/overview.tsx` — Overview tab: MODEL, GIT, SUBAGENTS frames, their timers and data (`session.start` for interactive sessions, `tool.call`, `classic.PreModelSwitch`, `classic.PostModelSwitch`).
- `hooks/overview-data.ts` — the Overview's data shapes and helpers (formatting, `parseCi`, `commandDir`, `repoOf`, the scan's `scanArgs` / `repoDirs`, `repoTree`; no `$`).
- `hooks/changes.tsx` — Changes tab: its timer (`session.start` for interactive sessions), git reads, the tree and the diff box; `changedCount` and `dropDiff` for the tab bar.
- `hooks/changes-data.ts` — the Changes tab's parsers and tree (`parseStatus`, `parseNumstat`, `buildTree`, `drawablePatch`; no `$`).
- `hooks/files.tsx` — Files tab: its timer (`session.start` for interactive sessions), the folder and file reads, the find field, the tree and the text; `isFileShown` for the tab bar.
- `hooks/files-data.ts` — the Files tab's listings, query and ranking, and the lines drawn (`toListing`, `parseQuery`, `matchFiles`, `toLines`, `windowOf`; no `$`).
- `hooks/file-actions.ts` — what a file row does besides opening, for Changes and Files: `toChat`, `reveal`, `pathText` (no `$`; the hooks pass closures as `ActionIo`).
- `hooks/explain.tsx` — Explain tab: chats and `$.model.fork` calls.
- `hooks/decisions.tsx` — Decisions tab, the `decisions` tool's `tool.call`, `D<n>` mentions on `prompt.submit`.
- `hooks/know.tsx` — Know tab: the note list and its answers, `session.start` (loads the on/off pick), `knowLive` (the checks' runtime state).
- `hooks/know-prompt.ts` — the Know check's rules and prompts, `parseNote`, `checkOutcome`, the gate and backoff numbers, `noteDraft` (no `$`).
- `hooks/subagents.ts` — subagent model/effort picks: `session.start` (loads the saved picks), `agent.spawn`, `effortOf` for `turn.step`.
- `hooks/system.ts` — the fixed system prompt section (`RULES`).
- `hooks/shared.ts` — constants, `live` (what hooks learn as the session runs), text helpers.
- `types/index.d.ts` — the `$.state` contract (`PluginState['session-panel']`) and its value types.
- `.claude-plugin/plugin.json` — manifest. `marketplace.json` — makes this repo installable.
- `tests/` — `panel.test.tsx` (the Overview frames, the repo scan and tree, the refresh's redraws), `tabs.test.tsx` (tabs, chats, decisions, rules, subagent picks), `know.test.tsx` (parser, outcomes, gate, notes, explanations, replies and Submit, the saved on/off pick), `spend.test.tsx` (prices, the MODEL frame's spend lines, the reset after `/clear`), `changes.test.tsx` (status and numstat parsers, the tree, the patch cut, the tab's controls), `files.test.tsx` (listings, query, ranking, the lines drawn, opening and closing a file, the find field, Path and Finder in both tabs).
- `tsconfig.json` — extends the types the engine lays in `.claude-plugin/types/` (gitignored, written on load).

## Rules the validator enforces

`claude plugin validate .` refuses a module that breaks these, and the module then does not load:

- `on` is only ever called as `on('<event>', …)`. Passing `on` to a function that registers is fine (`registerOverview(on)` as a statement); keeping a registration's value is not.
- An event without a matcher is registered once per plugin. Events with a matcher (`ui.render` on the Pane, `tool.call` on the `decisions` tool) may repeat.
- `$` is only spelled `$.noun.event(...)`; it is never passed to a function of ours. Helpers take plain values; anything that calls `$` lives inside a hook body (closures there may call `$`).
- `read` / `update` take an `atom` defined with literal `plugin` and `key` in the same file. Each file declares the atoms it uses; the same key in two files is the same value.

## How it works

- **Pane.** The Pane's `ui.render` hooks nest in registration order. `register.tsx` registers first, so its hook is outermost: it draws the tab bar and `next(e)` below it. Each tab's hook returns its body when `tab` is its own, else `next(e)`.
- **State.**
  - `$.state` (atoms) holds `tab`, `chats`, `chatId`, `nextChatId`, `decisions`, `decisionId`, `nextDecisionId`, `agentModel`, `agentEffort`, `notes`, `noteId`, `nextNoteId`, `isKnowOn`, `spend`, `cacheTtl`. A hot reload keeps them; a new session starts empty. `update` redraws the readers.
  - Module variables hold the rest (`repos`, `agents`, `usage`, `live`, `knowLive`, the Changes tab's repos, collapsed folders and open diff, the Files tab's listings, open folders and open files, the subagent effort map, the `typed` text of Decisions and Know); a reload restarts them and the next tick or event refills them.
  - A render hook never writes state (the host refuses it): writes happen in handlers and other events.
  - `$.store` keeps `agentModel` / `agentEffort` between sessions: the SUBAGENTS dropdowns write both the atom and the store; `session.start` in `subagents.ts` (every session, `-p` included) loads the store into the atoms, a value outside the lists ignored.
  - `$.store` also keeps the Know check's `knowOn`, `knowSeen` and `knowKnown` (50 lines each).
- **Overview.**
  - `session.start` (interactive sessions only: a `-p` or SDK run reads no git or gh) starts one timer (agents + usage, 2 s; local calls only) and calls `refreshAll()` once.
  - `scan` runs `find` three levels deep for `.git` (`scanArgs`: the session folder, its children and theirs; `node_modules` pruned). `repoDirs` keeps 30, dropping the deepest first; `root` equal to `$HOME` or `/` sets `isScanSkipped` and scans nothing.
  - `refreshAll` (scan repos, then `git status` and `gh pr view` for every repo) runs at session start and from **↻** only. `isRefreshing` stops overlap; `gitAt` drives the "Ns ago" label.
  - After a `Bash` call matching `GIT_CMD`, `tool.call` finds its repo (`commandDir`: `git -C`, a leading `cd … &&`, else the session's directory read before the call; `repoOf`: the innermost scanned repo) and queues it in `pending`; 3 s after the last such call `refreshRepo` reads those repos' git status, and `gh` only when a queued command matched `REMOTE_CMD` (a push, a branch change, a gh write), the repo's `hasGh` is true and its `ghAt` is `GH_GAP_MS` (60 s) old. A directory outside every scanned repo is skipped. `refreshAll` reads every repo's git and gh side by side and invalidates after each answer, so a slow or failing one holds back no other row.
  - The GIT frame draws `repoTree`: one row per repo or plain folder, `lead` before its name and `rest` before the lines under it; a one-entry folder joins its child.
  - `readGh` makes one `gh pr view` call; CI comes from its `statusCheckRollup` and is kept only for an `OPEN` PR. There is no `gh run list`.
  - The 2 s timer reads agents, model and usage only while the pane is placed and shown on Overview; otherwise agents alone while one runs (so its end time stays right), and nothing else. It invalidates only when that data changed, a subagent runs, or every 15th tick (30 s, for the "ago" labels).
  - `spend` sums usage by who asked (`withSpend` in `shared.ts`): `session` from every `turn.step` result (main loop and subagents, priced by the result's model), `explain`, `knowCheck` and `knowExplain` after each `$.model.fork` (priced by `live.model`, the model a fork runs on). `usdOf` prices from `PRICES` (list prices; a cache write at 1.25x input for a 5-minute cache, 2x for 1 hour, at the session's TTL, the `cacheTtl` atom); a model not listed counts in `unpriced`. The sums count from the session's `startedAt` (`spendingSince`): each write reads `$.session.usage()` and passes it to `withSpend`, and the 2 s timer applies the same rule, so a `/clear` (`startedAt` moves) starts `spend` over at the first of them, whichever tab shows; `since` 0 only takes the first value.
  - The MODEL frame's last two lines, drawn by `spendRow` in fixed columns (label 8, $ 9, then `i/o` input/output tokens) so they line up: `session $total i/o` (the /cost total) and `pane ~$ i/o` (`–` while any pane request is unpriced), each `fit` to the frame.
  - MODEL dropdowns write the `/config` rows with `$.config.set` (rows found at `session.start`, `settings`), falling back to `$.command.run` (`/model`, `/effort`, queued until idle). `classic.PreModelSwitch` and `classic.PostModelSwitch` record the switch's `cache_ttl` in the `cacheTtl` atom (the session's prompt-cache TTL, `''` until a switch reports one; read as 1 hour), PreModelSwitch before it decides. `classic.PreModelSwitch` answers `allow` once, when `requested_model` or `to_model` names `live.switchTo` (the model a pane pick set). A dropdown opens only when `settings` or `commands` has it.
  - SUBAGENTS dropdowns write `agentModel` / `agentEffort` (`inherit` by default), in the atom and in `$.store`.
  - PR and CI rows open their https URL with `open`, else `xdg-open`.
- **Subagent picks.** `agent.spawn` skips forks, teammates, workflow agents and resumes. Otherwise:
  - model: the call's `model` if set, else the pick unless `inherit`.
  - effort: a leading `effort: <level>` line in the prompt (removed before the spawn), else the pick unless `inherit`; recorded per `agentId`. `turn.step` (register.tsx) rewrites `effort` on that agent's requests through `effortOf`; `turn.complete` drops the record.
  - `turn.step` on the main loop records `live.model` / `live.effort`, and `live.mainAt` when the request ends.
- **Explain.**
  - `+` adds a chat, `x` deletes it. A chat is `{ id, history, draft, isAsking, notice, isColdWarned, saves }`.
  - A question: `$.model.fork({ prompt })`, `prompt` from `explainPrompt`: `RULES`, the condensed `/brief` rules (`BRIEF`), `listDecisions`, the newest turns up to 20 and `MAX_HISTORY_CHARS`, then the question. The prompt is the fork's uncached tail, so each part costs full input price on every question.
  - Each answer is stored with escape sequences stripped (`clean`) and keeps its `usage`; the chat shows it, and warns when `cacheWrite` reaches `COLD_CACHE_TOKENS` (the main cache was cold).
  - `live.mainAt` is when the main loop's last request ended (`turn.step`) or a fork last answered. Idle the session's prompt-cache TTL (`cacheTtlMs` of the `cacheTtl` atom) or more, and the main loop not running, the first ask only sets a `notice` with the context size and `isColdWarned`, and puts the question back into `draft`; the next ask sends.
  - Not answered → `notice`, and the question goes back into `draft`. A chat closed while asking drops the reply.
  - Each put-back into `draft` adds one to `saves`; the `Input` key is `chat-input-<id>-<saves>`, so the field is drawn fresh and shows the question (see Decisions' answer fields: the host empties a field once an Enter is handled).
- **Decisions.**
  - The tool refuses a call from a subagent (`e.agentId` set) with `deny`, and a call whose input does not have the schema's shape (`decisionsInputError` names the field), changing nothing.
  - The tool `mcp__session-panel__decisions` (registered with `isDeferred: false`) takes `{ upsert?, remove? }`; `applyDecisions` removes, then upserts. An upsert without `id`, or with an unknown one, takes the next number: `nextDecisionId`, or past the highest listed id if that is higher. The change is applied inside `update`, so a number is never reused and concurrent calls neither collide nor drop items. Replacing an item clears its answer and its typed text, and adds one to `saves`. The result lists the open items.
  - A selected item that disappears is deselected.
  - The answer `Input` and **Submit** stay open while the main agent runs: the host queues a plugin's prompt sent mid-turn and runs it once idle.
  - Answer fields: the host keeps a field's text by `key` and prefers it to `value`, drops it when a draw brings another `value`, and empties it once an Enter is handled, which can land after the redraw that brings the saved answer. So:
    - `onInput` keeps typed text in the module map `typed`, never the atom (a new `value` would reset the field mid-typing); it redraws only when an item turns answered or unanswered.
    - Enter saves the answer and adds one to `saves`; the `Input` key is `decision-input-<id>-<saves>`, so each save draws a fresh field that shows the saved text.
  - Submit saves the typed text first, then sends `answersDraft` through `$.prompt.submit`: each answered decision quoted whole (`@` and `ultra…` made inert), then `Answer to D<n>: …`. `formatAnswer` sends a leading option number as `option <n>`, never the option's text: text the agent wrote does not come back as the user's words. Sent, those items leave the list; a dropped prompt keeps them (the host shows the reason), a rejection is a toast, and no answer at all is a toast.
  - `prompt.submit` attaches the items a prompt names (`MENTION`: `D<n>` not inside a longer word, nor followed by `.` and a word character (`D3.js`)) as `context`, labelled as assistant-written data. The panel's own prompts (`origin` this plugin) are skipped: Submit's text already quotes them.
  - The answer `Input` is `rows={3}`: a long answer wraps instead of scrolling out of sight. It sits below the bordered box, as in Know: the host sizes an `Input` to the pane's full width, so inside a border and padding the field overflows and cuts its text.
- **Know.**
  - `turn.step` on the main loop starts a check beside the request (never awaited) when: `isCheckStep(index)` (6, 12, 18 …), no check running, no note offered this turn (`knowLive.offeredTurn`), `isKnowOn`, fewer than `MAX_OPEN_NOTES` (3) notes, and `$.ui.panes()` has the pane placed and shown.
  - The check: `$.model.fork` with `knowPrompt(knowSeen, knowKnown, open decision titles)`. `parseNote` reads `learn: none` (the word alone) or `learn` / `tag` / `explain`, strips escape sequences, and cuts the explanation at 4000 characters; a line over 240 characters is unparsable. `checkOutcome` then names the result: the fork's `reason`, `none` / `unparsable`, `duplicate` (a line in `knowSeen` or `knowKnown` by `noteKey`), `off` (turned off while the fork ran), `stale` (`live.turnId` moved on), `full` (3 notes), else `shown`, and the note joins `notes` and `knowSeen`. `knowLive.last` keeps the outcome and usage for the tab's header.
  - A note stays until it is answered or sent; prompts never drop it.
  - Answers: Understood / Knew this already add the line to `knowKnown`; Not relevant / Dismiss only remove it. Couldn't understand and Explain fork `explainNotePrompt`; the fork's answer goes through `cleanExplanation` (escape sequences out, 4000 characters), as a check's explanation does.
  - The reply field works as a decision's answer field: `rows={3}`, typed text in the module map `typed` (a redraw only when a note turns replied or not, for its `●` and the count), Enter saves `draft` and adds one to `saves`, key `note-input-<id>-<saves>`.
  - Submit (`know-submit`, below the list with `<n> replies ready`), as in Decisions: every typed reply saved first, then one `$.prompt.submit` with `noteDraft` of every note with a reply (each quoted as `K<n> · tag · line`, `@` and `ultra…` made inert, then `Reply to K<n>: …`). Sent, those notes are closed as known and deselected; a dropped prompt keeps them with their replies (the host shows the reason), a rejection is a toast, and no reply at all is a toast. The reply `Input` sits below the bordered box. The reply `Input` and Submit stay open while the main agent runs, as in Decisions.
- **Changes.**
  - Repos: `live.repos`, which the Overview's `scan` sets (and marks `live.isChangesStale`). The Overview's `tool.call` marks it stale after `Bash`, `Edit`, `Write`, `MultiEdit` or `NotebookEdit`.
  - A 2 s timer (`session.start`, interactive only) reads every repo when the tab is shown (the pane placed and shown, `tab` is `changes`) and it was just opened, is stale, or was read 10 s ago; off the tab, only a stale list while the pane is shown, at most every 10 s (the tab bar's count). Each repo: `git status --porcelain=v1 -z -uall`, then `git diff HEAD --numstat -z -M` for counts (skipped with no HEAD). Each one that fails shows its error alone.
  - The git helpers take `run` (a closure over `$.process.run`), never `$`. Every `git diff` runs with `--no-color --no-ext-diff --no-textconv`, so a repository's diff drivers run nothing.
  - A file row draws its name alone, colored by status (`STATUS_COLOR`), through `unlinked`: a zero-width space in front, so a terminal that links bare file names (Orca links a word of `[A-Za-z0-9._+-]` naming a file under its folder, and a plain click on it opens its own menu) leaves the row's click to the pane.
  - Collapsed rows are a module `Set` of repo dirs and `<dir>\0<folder key>`; empty means all expanded. Collapse all adds every key of the trees drawn.
  - The open file and its `diff` are module variables. A file press: the same file closes it; another replaces it (a reply that lands after a newer press is dropped). The first open re-opens the pane with `WIDE_PANE_OPEN` (columns 200, which the dock caps at 45%), closing re-opens with `PANE_OPEN`; the tab bar's `show` calls `dropDiff` on leaving the tab and narrows the pane when it dropped one. Each timer read re-reads the open file's patch, and closes the diff when the file left the list.
  - The patch: `git diff HEAD -M -- [from] path`; an untracked file, or a repo with no HEAD, `git diff --no-index -- /dev/null path` (exit 1 is a diff). `drawablePatch` drops git's headers before the first `@@` and cuts at the last hunk start within 3,000 lines (one longer hunk is drawn whole, as a cut hunk does not parse). It is drawn by `Code format="diff"` with `path` for the highlighter.
- **Files.**
  - Paths are relative to the session folder (`$.session.root()`), `''` the folder itself. `listings` keeps each folder as last read, `expanded` the open ones; only the session folder and open folders are listed (`readTree`), so a large tree costs what is on show. A link shows as what it leads to.
  - A 2 s timer reads when the tab is shown and was just opened or last read 5 s ago (`POLL_MS`): the open folders, then the file on show, read again only when its `mtimeMs` or `size` moved. It redraws only on a change.
  - One region scrolls: a pane allows one `overflowY="scroll"` Box with nothing beside it, so the text takes the tree's place rather than sitting next to it. The find field, the file tabs and the path row are above that Box and stay put.
  - `openFile` puts the file in `files` with `mtimeMs` -1 (so the first read always lands), shows it, widens the pane, and opens the tree down to it. `showTree` scrolls back to the file's row by its `key`. The tab bar's `show` widens or narrows the pane by `isFileShown`; the files stay open across tabs.
  - `windowOf` draws at most `MAX_LINES` lines and `MAX_CHARS` characters from the file's `from` on: the host draws 100,000 characters of `Code` in one tree, and nothing can scroll to a line inside a `Code`, so a `:line` jump moves the window's start.
  - `drawable` replaces control characters with U+FFFD: `Code` and `Text` refuse them, and one refused element drops the whole tab. File names go through `printable` in labels and keys.
  - The find field searches `names`: `git ls-files -co --exclude-standard` of the session folder and each scanned repo, else `find` (not in `$HOME` or `/`). Read when a search starts and the list is over 10 s old, one read at a time. The output is cut at the host's 4 MiB; `parsePaths` drops the last, cut path.
  - The field's `value` is always `''`, so a redraw while typing keeps the text; each search done adds one to `finds`, part of its `key`, which draws an empty field.
  - Colors come from the Changes tab's last read (`changedFiles`).
- **File actions (Changes and Files).**
  - A pane has no drag event, so the Path button stands in for dragging a path: `toChat` reads the box for the character before the cursor, then `$.prompt.fill` inserts the absolute path and a space.
  - `reveal` runs `open -R` (selects the item, never opens it), else `xdg-open` on its folder.
  - `withActions`, in each tab's render hook, wraps a row in a keyed `Box` whose two buttons show on `hover`; `ACTIONS_WIDTH` is the room each row's name leaves for them.
- **System prompt.** `prompt.compose` appends the section `session-panel:rules` (`RULES`, fixed text) with scope `session`, except for `teammate`, `bare`, `print` and `sdk-preset` prompts. Its text never changes mid-session, so it never moves the prompt cache.

## Add a feature

1. Data from a timer or hook goes into a module variable, or an atom when the pane draws it and it should survive a reload.
2. Draw it inside the owning tab's `ui.render` hook. Overview boxes use `frame(title, color, right, rows)`; keep columns fixed-width with `padEnd` / `padStart` (see `meter`).
3. Mind the width: `width` (pane columns − 6) and `fit(text, width)`.
4. Keep to the validator's rules above, then run the checks below. In a session with hot reload on, the pane reloads when the turn ends.

## Checks

```
claude plugin validate .
claude plugin test .
```

Type-check: the engine lays `.claude-plugin/types/` on first load; then `tsc -p .` works. Before that, use a tsconfig outside the repo that includes the API file from the plugin-authoring skill (`types/claude-code.d.ts`), `hooks`, `types` and `tests`.

Tests run with no process or network. `$.ui.mount` needs `mock.clock(on)` because the render reads `$.clock.now()`. A test's own `on(...)` hooks (the bottom of a chain) are registered before its first `$` call.

## Known limits

- Subagent progress needs `TodoWrite`. `TaskCreate` / `TaskUpdate` are not handled.
- A subagent's effort is recorded when `agent.spawn` resolves; a request the subagent sends before that runs at the engine's effort.
- Explain answers and Know checks run on the main session's model; `$.model.fork` takes no model or effort.
- Rate limits are percentages only.
- The session's `$` is the /cost total, which likely includes the panel's forks too (a fork runs the same query engine as a subagent); not measured on a live session. `PRICES` is a fixed table: a price change or a new model needs an edit.
- The dock needs a fullscreen transcript and 110+ columns, else the pane sits inline above the prompt. Opened unasked (session start), it is placed from 144 columns, or 110 once the person has opened it and not closed it by hand since; `/panel` asks explicitly, so it is placed at any width.
- The `tool.call`, `prompt.submit`, `agent.spawn`, `classic.PreModelSwitch` and `classic.PostModelSwitch` hooks have no `.catch`: one that throws is skipped and the call goes on as it was; the `decisions` tool then has no answer and its call fails.
- The engine reports the prompt-cache TTL only with a model switch (`cache_ttl` on `classic.PreModelSwitch` / `classic.PostModelSwitch`). Until one, the panel assumes 1 hour; a TTL change mid-session (to 5 minutes in usage overage, or back to 1 hour) shows only at the next switch.
- Where an organization manages Claude Code, `prompt.compose` and the classic hooks (`classic.PreModelSwitch`, `classic.PostModelSwitch`) may not reach an installed plugin: the rules section and the no-prompt model switch are then absent, and the cache TTL stays at 1 hour.
- No surface lets a pane draw over the transcript: the Changes diff opens inside the pane, widened to the dock's 45% ceiling. A width the person dragged wins, and an inline pane (narrow terminal, no fullscreen) keeps its size.
- Text typed but not saved lives in a module map: after a hot reload the field may still show it, but Submit sends only what was saved.
- While an `Input` has focus the host draws `⏎ <submitLabel>` beside it, and `· \⏎ new line` when `rows` ≥ 2 and the pane is wide enough; no prop hides it.
- The `gh` calls assume `gh` is signed in; a refresh costs one `gh pr view` per repo it reads.

## Conventions

- English for code, comments, docs and commits.
- One file per tab or concern; a file past roughly 500 lines splits by frame.
