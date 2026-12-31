/*
 * automation-rules.js — every rule registered with task-automation.js, in one list (docs/TASK-AUTOMATION.md).
 * Required by both server.js and todo-cli.js, so a completion runs the same rules wherever it happens.
 * To add a rule: write it in its project's module, register it here, list it in the doc, test it.
 */
'use strict';
const automation = require('./task-automation');
const subscriptions = require('./subscriptions');

// Subscriptions (Mac PM): checking off "Switch X to the subscription card" marks X on the card and keeps ONE
// "Set the subscription card's autopay to $T" task up to date. Safe to run twice (subscriptions.test.js).
// undoNote (fb-1797884397511): what Undo tells Alex when this rule acted on the tick and stays done.
automation.register('subcard-autopay', { onComplete: (task, tasks, ctx) => { const out = subscriptions.onTaskCompleted(task, tasks); if (out !== tasks && ctx && ctx.markActed) ctx.markActed(); return out; },
  undoNote: 'The Subscriptions card change and the autopay task it updated stay as they are.' });

// Tickets (VPS PM, phase 2): Alex checking off a ticket's task closes the ticket. The other direction, and repairs,
// are ticket-tasks.js sync(), run by the server worker. Safe to run twice (closing a closed ticket does nothing).
const tickets = require('./ticket-store').open(require('./todo-store').DATA_DIR);
automation.register('ticket-task', { onComplete: require('./ticket-tasks').rule(tickets), undoNote: 'Its ticket stays closed.' });
// Self-improvement loop (VPS PM): Alex checking off a "Deploy: X (tested)" task (with its confirm) starts the deploy.
// Only the live checkout starts one (src/loop.js); a re-run finds the ticket no longer "ready" and does nothing.
automation.register('loop-deploy', { onComplete: require('./loop').rule(tickets), undoNote: 'The deploy it started goes on.' });

// Devices (VPS PM, 2026-11-25): Alex checking off "Set up SSH from X to Y" records that X reaches Y, so sessions on X
// also pick up Y's items (src/device-reach.js). Safe to run twice (an existing pair isn't added again).
automation.register('device-reach', { onComplete: require('./device-reach').rule(require('./todo-store').DATA_DIR), undoNote: 'The SSH link it recorded between the devices stays recorded.' });

// Waits for (VPS PM, 2026-11-26): checking off a task reschedules every task that waits on it (src/waits-for.js).
// Safe to run twice (the second run finds no task still waiting on it).
automation.register('waits-for', { onComplete: require('./waits-for').rule, undoNote: 'Tasks that were waiting on it keep their new due dates.' });

// Pages (VPS PM, 2026-11-27): a page with removeWhenDone: [taskId, ...] moves itself to Trash Pending when all those
// tasks are done (src/page-cleanup.js). Safe to run twice (the registry entry is gone after the first run).
automation.register('page-cleanup', { onComplete: require('./page-cleanup').rule({ dataDir: require('./todo-store').DATA_DIR, pendingDir: require('./trash-pending').defaultDirs().pendingDir }),
  undoNote: 'The page it removed stays in Trash Pending (Server > Trash can restore it).' });
// Money (VPS PM, 2026-11-26): checking off "Set the subscription card's autopay to $T" records T as the subscription
// card's actual autopay on the Money page (src/money.js autopayRule). Safe to run twice (same amount = no change).
automation.register('money-autopay', { onComplete: require('./money').autopayRule(require('./todo-store').DATA_DIR), undoNote: 'The autopay amount it saved on the Money page stays.' });
// Money paybacks (VPS PM, 2026-11-30): checking off a task with an expected payback ("TV split: X pays back their third")
// logs the money as income/refund on the Money page (src/money.js paybackRule). Safe to run twice (received = skipped).
automation.register('money-payback', { onComplete: require('./money').paybackRule(require('./todo-store').DATA_DIR), undoNote: 'The payback it logged on the Money page stays logged.' });

// VPS Claude sign-in renewal (VPS PM, 2026-12-24): checking off "CRITICAL: renew the VPS Claude sign-in ..." creates the next
// one (due completion + 23 days) through upsertAutoTask (src/vps-claude-renewal.js). Safe to run twice (never duplicates).
automation.register('vps-claude-renewal', { onComplete: require('./vps-claude-renewal').rule, undoNote: 'The next renewal task it made stays on the list.' });

module.exports = automation;
