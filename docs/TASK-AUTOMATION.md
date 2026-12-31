# Task automation: the one standard

_Alex, 2026-11-24: one documented system for automatic tasks, used by every project, so upgrading it upgrades everything. Built by the VPS PM. The design record is in the Ada vault: `Projects/AI Server/Plan — Task Automation Standard.md`._

"Automatic tasks" covers three things:
- tasks that check themselves off;
- tasks that a completion creates or updates;
- tasks that a page action creates.

**Rule for every project:** anything that creates, completes or reacts to tasks automatically goes through `src/task-automation.js`, registers in `src/automation-rules.js`, and is listed below. Never wire a project-specific hook into a route.

## The contract

| Piece | What it is |
|---|---|
| `completeLocked(tasks, task, {source, depth})` | **The only completion path.** The Tasks route, `todo-cli.js complete` and page buttons (Subscriptions on-card) all call it, inside `todoStore.withLock()`. It returns the same body as always: a repeating task returns the updated task (moved on, not logged to history); any other task returns `{ success, completedEntry }`, logged to history before it's removed. |
| `register(rule, { onComplete(task, tasks, ctx) })` | A rule that reacts to completions. It returns the new tasks array (or nothing) and may write its own data. **It must be safe to run twice.** `ctx` holds `source`, `depth`, `today`, `now` and `upsertAutoTask`. |
| `upsertAutoTask(tasks, autoKind, autoKey, fields, ctx)` | "One open task per kind (+ key), kept up to date". It updates the open one in place, keeping its id, or adds one. It's never duplicated. |
| `resolveAuto(autoKind, autoKey)` | The owner of a condition (a route, or the worker) closes its auto task when the condition is met. It goes through `completeLocked`, with `source: automation:<rule>`. **Never call it from inside a rule's `onComplete`**: it writes the store itself, and the rule's own write would undo it. |
| `task.then = { name, project, dueInDays, notes, then? }` | A code-free "when this is done, create that". It doesn't work on repeating tasks. **For now it can only be set by code**, because the task form and API don't accept `then` yet. |

## Durability, collisions, loops
- **Lock:** `todoStore.withLock()` is a cross-process lockfile, so the server and the CLI never write at the same time.
- **Outbox queue** (`data/automation-queue.json`): each rule's job is written **before** the completion is saved, then run straight away in the same request, so pages see the result at once. A job whose completion was never saved, because of a crash in between, is dropped after a minute and logged as `dropped`.
- **Retries:** if a rule throws, the completion stands, and the job stays queued. The server's worker (`automationTick`, every minute and at start-up) retries it about 1 min, 5 min, 30 min and 2 h after failures 1–4. On the 5th failure it moves to `data/automation-dead.json`, and **one dashboard ticket** is filed ("Task automation stuck: …"), so nothing is ever silently dropped. A job that dies during a CLI completion is ticketed by the next worker run (`ticketed` flag).
- **Retrying a dead job:** once the cause is fixed, `node src/todo-cli.js automation` lists the queued and dead jobs, and `node src/todo-cli.js automation retry <jobId>` (`retryDead`, under the todo lock) moves a dead one back to the queue with its attempts reset and runs it. The requeued job is marked `confirmed`, so a repeating task completed again since isn't dropped as never saved. If it fails again it gets the normal retries. A job whose key is already queued or done is refused, and so is any `loop-deploy` job, so a retry can never start a deploy.
- **Broken files never block completions:** an unreadable queue, log or dead-list file is kept as `<name>.corrupt-<time>` and started fresh. The worker's queue step and roll-forward step fail separately.
- **No loops:**
  - Each job has a key (`rule:taskId`, plus the date for repeating tasks). The same key is never queued twice, and never again once it's done.
  - An automation that triggers more automation goes one level deeper. Past depth 3, the job is dead-lettered with the reason.
  - Only automation counts toward that cap: a person ticking off a `then` chain by hand never hits it.
  - A queued job runs only if its completion was really saved: the task is gone, or for a repeating task, `lastCompleted` is that day.
- **Audit:**
  - `data/automation-log.json` (last 1000) records each run's key, rule, result (done / retry / dead / dropped) and attempts.
  - Automatic completions carry `source` in history.
  - Generated tasks show an **auto** mark in the Tasks tab.
  - `GET /api/automation` (admin) returns the queue, the dead list, recent runs and the rules.
- **Repeating tasks:** the "roll a missed skippable task forward" step is saved by the worker. `GET /api/todo` only shows the rolled view and never writes.

## Tickets (phase 2, 2026-11-24)
- **One write path:** every ticket write (`data/feedback.json`) goes through `src/ticket-store.js`, which has a cross-process lockfile (`data/.feedback.lock`). That covers the routes, the agent `feedback` tool, the bug crawler, the deploy auto-close, the purge and the dead-letter hook. Sessions use the API, never the file. **Lock order is always the todo lock, then the ticket lock.**
- **Repeats:** a ticket filed with a `dedupeKey` that matches an existing ticket doesn't make a new one. If that ticket is open it's updated (`repeats`, `lastSeenAt`, a note); if it's closed it's reopened with a dated note. Only admins and the server's own scripts can set a key.
- **Self-closing:** `POST /api/feedback/resolve {dedupeKey, note}` (admin) closes the open ticket with that key. The health check files one ticket per check (`health:<check>`) and resolves it when the check passes again. The bug crawler keys by title (`crawler:<slug>`), and dead-letter tickets by job key.
- **Tickets that need Alex** (`needsAlex: true`, set by the API, the agent tool or the person button on the ticket card) get exactly one task: `autoKind: ticket`, `autoKey` = ticket id, project AI Server. Checking that task off closes the ticket (the `ticket-task` rule). Closing, deleting or unflagging the ticket closes the task. `src/ticket-tasks.js` `sync()` reconciles both directions every minute and after each ticket change, so a lost run is repaired. A deleted task unflags its ticket instead of coming back.

## Undo / Reopen (fb-1797884397511)
- **What Alex sees:** a 10-second **Undo** toast after a tick on the homepage, the Tasks page and the to-do widget (`public/components/TaskUndo.js`), and a **Recently completed (last 3 days)** list under the Tasks page with **Reopen** (asks first). Both call `POST /api/todo/tasks/:id/reopen` (`src/task-reopen.js`; body `{entryId}` for a history entry), which has the same visibility check as `/complete`.
- **What is saved at the tick:** a one-time task's completed entry carries `undo: { snapshot, keys, acted }` (the task exactly as it was, the job keys of that tick, and the rules that really changed something). A repeating tick gets a record in `automation-undo.json` (last 200) with the previous and new `lastCompleted` / `nextDue` / `updatedAt`. Snapshots are dropped from history after 4 days; `undo` is never sent to a page.
- **Reopen (`reopenLocked`)** puts the one-time task back exactly as it was and removes its completed entry, or puts a repeating task's dates back (refused if its dates changed since the tick; an edit made after the tick is kept). The task is written before the entry is removed, so a crash can't lose it.
- **Refused:** after 3 days; for a completion made by automation (`source: automation:…`: whatever closed it would close it again); for `deploy` tasks (a Deploy tick started a deploy); when the task, or a newer task with the same `autoKind`+`autoKey`, is already on the list; for entries from before Undo existed. The completed list shows the reason (`undoBlocked`) instead of a Reopen button.
- **Side effects:** a rule counts as having acted only if it returned a task list with different content, or called `ctx.markActed(detail)` because it changed something outside the task list. Rules that acted are reversed where safe, otherwise listed in `notReversed` with the rule's `undoNote` in `notes`:
  - `then`: the follow-up this tick created is deleted if untouched (`updatedAt === createdAt`); an edited one stays.
  - `ticket-task`: the server's `reopenHooks` (`ticket-tasks.js`) put the ticket back to its old status, `processedAt` and `processedBy`, keeping its `taskId`, so `sync()` doesn't tick the task again. A ticket task whose ticket was closed or answered some other way, or changed since the tick, is not reopened.
  - Everything else (money, subscriptions, device reach, waits-for, page cleanup, renewals) stays done and is reported.
- **Re-ticking after an Undo:** done keys of rules that did nothing or were reversed are cleared, so they run again; a rule that acted and stays done keeps its key and never runs twice. A job of the undone tick still waiting to retry is cancelled, but only after the hooks succeed (a failed hook changes nothing). Each tick's record lists only the jobs that tick queued, so a second tick the same day never reports or clears the first tick's effects.

## Adding a rule
1. Write the handler in its project's module (pure where possible), safe to run twice.
2. Register it in `src/automation-rules.js`, with an `undoNote` (what stays done if the tick is undone).
3. If it changes anything outside the task list, call `ctx.markActed(detail)` when it really did, so Undo can report it.
4. Add it to the list below.
5. Add tests for the rule, and keep `src/task-automation.test.js` and `src/task-reopen.test.js` green.

## Current rules
| Rule | Project, owner | What it does |
|---|---|---|
| `subcard-autopay` | Subscriptions (Mac PM) | Checking off "Switch X to the subscription card" marks X on the card and keeps one "Set the subscription card's autopay to $T" task up to date (`src/subscriptions.js`, 56 checks in `subscriptions.test.js`). |
| `ticket-task` | Tickets (VPS PM) | Checking off a ticket's task closes the ticket (`src/ticket-tasks.js`, tests in `ticket-store.test.js`). |
| `waits-for` | Tasks (VPS PM, 2026-11-26) | Checking off a task reschedules every backlog/scheduled task whose `waitsFor` is that task: `scheduled`, due `releaseBusinessDays` weekdays (Mon-Fri, no holidays) after the completion day, `waitsFor` cleared, a note line added. Repeating waiters are left alone. While the target is open, waiting tasks are hidden from today/upcoming/past-due and `todo-cli today`; they still show in `list` and Manage (`src/waits-for.js`, `src/waits-for.test.js`). |
| `page-cleanup` | Pages (VPS PM, 2026-11-27) | A page registry entry may carry `removeWhenDone: [taskId, ...]` (1-10 ids; set by an admin with `PATCH /api/pages/:id`, `null` clears it). When a task is checked off, every page listing it is checked: if none of its listed tasks is still open, the page is removed. The registry entry is dropped, and `data/pages/<id>.json`, `data/history/<id>/` and `data/media/page-<id>/` are moved (never deleted) into Trash Pending as one folder `page <id> <date>` (with `registry-entry.json`), plus a `_Manifest.md` entry saying why and how to restore. Staging uses `data/trash-test/` (same dirs as `src/trash-pending.js`). A task id that doesn't exist counts as not open, so a typo'd id never holds a page back (and the page goes when the real ones finish). Repeating tasks stay open, so they hold a page. Safe to run twice (`src/page-cleanup.js`, `src/page-cleanup.test.js`). |
| `money-autopay` | Money (VPS PM, 2026-11-26) | Checking off "Set the subscription card's autopay to $T" (the `subcard-autopay` task) sets the Money page's subscription card's actual autopay to T. It takes only the money lock (`data/money/.lock`) inside the todo lock; money code never takes the todo lock. No amount in the name throws, so the job is retried and then ticketed (`src/money.js` `autopayRule`, tests in `money.test.js`). |
| `money-payback` | Money (VPS PM, 2026-11-30) | Checking off a task that has an unreceived expected payback (`expectedPaybacks` in the money store, added with `money-cli.js add-payback`) logs one manual `income/refund` transaction (money in, today in New York) on its account and sets `receivedAt` and `txId`. A received payback is skipped, so a second run does nothing. Takes only the money lock; never logs the amount (`src/money.js` `paybackRule`, tests in `money.test.js`). |
| `vps-claude-renewal` | VPS sign-in (VPS PM, 2026-12-24) | Checking off a task with autoKind `vps-claude-renewal`, or named "CRITICAL: renew the VPS Claude sign-in ...", creates the next one (due 23 days after completion, an estimate; High, devices any, same project) through `upsertAutoTask`, so it is never duplicated. The renewing session corrects the date from `claude auth status` (`src/vps-claude-renewal.js`, tests in `vps-claude-renewal.test.js`). |
| `then` (built in) | any | `task.then` chains. |

## Scope
- **In:** dashboard tasks (`data/todo_tasks.json`), including repeating tasks.
- **In since phase 2:** feedback tickets (above).
- **Project boards** (`project-dash.js` lanes) join **project by project**. Fiverr is the first contender. Candidate rules are listed in the vault plan.

## Self-improvement loop (2026-11-25)
_Plan and Alex's rulings: Ada vault `Projects/Auto Ticket Processing/Plan — Self-Improvement Loop.md`. Scripts: `~/ops/loop/` (not in this repo)._
- **Nightly (11pm Eastern), `~/ops/loop/nightly-loop.py`:** every test file and a headless GET-only check of every tab (`smoke.js`) → keyed bug tickets that close themselves. On a quiet night, ≤3 improvement **proposals** (Sonnet, read-only, one area a night). Then ≤3 stalled-project items (Haiku with excerpts only and no tools): approval items become proposals, decision and hands items get a task for Alex. Model runs use `--safe-mode` and deny reading secrets, the vault and data.
- **Tickets:** `stage` (proposed → approved / declined, building → ready → deploying → deployed, failed, pm), `kind` (approval / decision / hands), `source` (loop / loop-project). Reopening clears the stage, unless the refile sets one.
- **Dashboard (`src/loop.js`):** the Home **Proposals** card (Approve / Later / Decline); `POST /api/loop/ready` → one "Deploy: X (tested)" task (`autoKind: deploy`); `GET /api/loop/status`; `POST /api/loop/pause` (kill switch `~/ops/loop/PAUSED`).
- **Deploy tasks:** only Alex, signed in (not the loopback system admin, not the CLI), can tick one, and the server asks for a confirm first. The `loop-deploy` rule then starts `~/ops/loop/deploy-ticket.py` from the live checkout only.
- **Builder and deploy runner: OFF** until the builder has a sandbox (a separate user that can't reach the dashboard or read this account's files; it needs Alex's sudo). Both are gated by `~/ops/loop/BUILD_ENABLED`. Why: the builder runs the code it wrote (tests, a boot) before it's reviewed (Opus review, 2026-11-25).

## Page buttons and the greeting banner (2026-11-27)
- **Task buttons:** any element in a page widget's html with `data-task-done="TASK_ID"` (for example `<button data-task-done="task-123">Purchased</button>`) is hidden until the page loads the viewer's task list (`GET /api/todo/tasks`, already filtered to what they may see). It shows only if that task is in the list (so it exists, is visible to that user and is still open). Clicking asks for confirmation, then `POST /api/todo/tasks/:id/complete` (the normal completion path, so rules such as `page-cleanup` run) and the button becomes "Done ✓". The 303 wall (`authorizeRole`) already refuses completing a task the user can't see. Non-admin page saves still strip all raw html (`restrictPageDoc` unchanged).
- **Greeting banner:** custom pages hide the "Good morning" banner unless the page doc sets `showGlance: true` (admin-authored). The legacy home is unchanged.

## Home cards: Oldest overdue task (Alex, 2026-11-27)
A Home card for Alex only (`public/components/HomeView.js` `loadOverdue()`, hidden unless there is something to show). From 08:00 Eastern each day it shows the oldest overdue open task (scheduled `dueDate` or repeating `nextDue` before today, ties by `createdAt`), with its project, days overdue and due date, and two buttons. **Defer** opens the normal task editor (`window.openEditTodoModal`); saving that task there (the editor fires an `ada-todo-saved` event) counts as handling it, and closing without saving leaves the card. **Delete** asks with `adaConfirm` (a repeating task says it deletes the whole series), calls `DELETE /api/todo/tasks/:id`, then counts as handled. Handled hides the card until 08:00 the next day; the date is stored in `data/overdue-review.json` (`{handledDate}`), so it holds across devices. Left out: tasks with an `autoKind` other than `ticket` (deploy, autopay and so on). Ticket tasks ARE offered: deleting one unflags its ticket (`ticket-tasks.js` sync) and the confirm says so. Also left out: tasks with `waitsFor`, and undated backlog tasks. Skippable repeating tasks are rolled forward first, like the Tasks list. Endpoints (`src/server.js`, logic and tests in `src/overdue-review.js` / `.test.js`): `GET /api/todo/overdue-review` returns `{task|null, handled, showFrom, daysOverdue, dueDate}`; `POST /api/todo/overdue-review/handled` stamps today. Both are admin-only through `authorizeRole` and also refuse any user but `alex` (the loopback `system` admin counts as Alex, as everywhere else).
