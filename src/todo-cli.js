#!/usr/bin/env node
'use strict';

/**
 * todo-cli.js — operates directly on the JSON store, NOT over HTTP, so it
 * needs no password (contract §5: "The local Claude system on my Mac can
 * simply SSH in and add stuff when needed.").
 *
 * Reuses todo-engine.js / todo-store.js / todo-validate.js — the exact same
 * modules the HTTP API uses. No second, laxer parser.
 *
 * Usage:
 *   node todo-cli.js add --project "Chores" --type scheduled --name "..." --due 2026-08-30 --priority High
 *   node todo-cli.js add --project "Chores" --type recurring --name "..." --frequency "Weekly (Sun)" --next-due 2026-08-30 [--time "8:00pm"] [--skippable true|false] [--end-date 2026-12-31]
 *   node todo-cli.js add --project "Vault TODO" --type backlog --name "..." [--added 2026-08-26]
 *   node todo-cli.js list [--project X] [--type Y] [--json]
 *   node todo-cli.js complete <id> [--json]
 *   node todo-cli.js today [--device adaone|none] [--json]   (list takes --device too)
 *   node todo-cli.js claim <id> --device X [--json]          (a task listing several computers: the first to claim it keeps it)
 *   node todo-cli.js automation [retry <jobId>] [--json]     (queued and dead automation jobs; retry a dead one)
 *
 * `--json` on every command for machine-readable output (contract §5 —
 * "the caller is usually an AI agent").
 */

const engine = require('./todo-engine');
const store = require('./todo-store');
const automation = require('./automation-rules').create({ store, engine, sharing: require('./sharing') });   // docs/TASK-AUTOMATION.md
const { normalizeTask } = require('./todo-validate');
const { taskDevices } = require('./item-devices');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function output(json, data, plainFn) {
  if (json) {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  } else {
    plainFn(data);
  }
}

function fail(json, message) {
  if (json) {
    process.stdout.write(JSON.stringify({ error: message }, null, 2) + '\n');
  } else {
    process.stderr.write(`Error: ${message}\n`);
  }
  process.exitCode = 1;
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
}

function cmdAdd(args) {
  const raw = {
    type: args.type,
    name: args.name,
    project: args.project,
    // --device mac,adaone or --device any (every computer) lists several; the first to start it claims it (todo-cli.js claim)
    ...(typeof args.device === 'string' && (args.device.includes(',') || args.device.trim().toLowerCase() === 'any') ? { devices: args.device } : { device: args.device }),
    waitsFor: args['waits-for'],
    releaseBusinessDays: args['release-business-days'],
    priority: args.priority,
    notes: args.notes,
    // --then-name "Install part" [--then-days 3]: when this is checked off, create that task
    ...(args['then-name'] !== undefined || args['then-days'] !== undefined
      ? { then: { name: args['then-name'] === true ? '' : args['then-name'], ...(args['then-days'] !== undefined ? { dueInDays: args['then-days'] } : {}) } }
      : {}),
    frequency: args.frequency,
    nextDue: args['next-due'] || args.due,
    dueDate: args.due,
    dueTime: args.time,
    endDate: args['end-date'],
    added: args.added
  };
  if (args.skippable !== undefined) {
    const b = toBool(args.skippable);
    if (b === undefined) return fail(args.json, `--skippable must be "true" or "false" (got ${JSON.stringify(args.skippable)})`);
    raw.skippable = b;
  }

  const { task, errors } = normalizeTask(raw, null);
  if (errors) return fail(args.json, errors.join('; '));
  const waitsErr = require('./waits-for').check(store.readTasks(), null, task.waitsFor);
  if (waitsErr) return fail(args.json, waitsErr);

  const nowIso = new Date().toISOString();
  const newTask = {
    id: engine.generateId(),
    ...task,
    sourceFile: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  store.withLock(() => {
    const tasks = store.readTasks();
    tasks.push(newTask);
    store.writeTasks(tasks);
  });

  output(args.json, newTask, t => console.log(`Added ${t.type} task "${t.name}" (${t.id}) to ${t.project}.`));
}

// --device X: X's items plus those of every device X reaches over SSH (src/device-reach.js); --exact: X's only;
// --device none: items with no device (the VPS or Alex's phone).
function deviceFilter(args) {
  if (args.device === 'none') return (t) => !taskDevices(t).length;
  const devs = args.exact ? [args.device] : require('./device-reach').reachable(store.DATA_DIR, args.device);
  return (t) => taskDevices(t).some(d => devs.includes(d));   // a several-computers task matches if any of them is in reach
}

// list/today show Alex's tasks (owner alex or none) unless --all: other users' tasks must not reach the device helpers as Alex's.
const ownedByAlex = (t) => !t.owner || t.owner === 'alex';

function cmdList(args) {
  let tasks = store.readTasks();
  if (!args.all) tasks = tasks.filter(ownedByAlex);
  if (args.project) tasks = tasks.filter(t => t.project === args.project);
  if (args.type) tasks = tasks.filter(t => t.type === args.type);
  if (args.device) tasks = tasks.filter(deviceFilter(args));   // --device adaone (+ the devices it reaches; --exact: only it) | none
  output(args.json, tasks, list => {
    if (!list.length) { console.log('No tasks.'); return; }
    for (const t of list) {
      const due = t.nextDue || t.dueDate || (t.added ? `(backlog, added ${t.added})` : '');
      console.log(`${t.id}  [${t.type}]  ${t.project} — ${t.name}  ${due}  ${t.priority}`);
    }
  });
}

function cmdComplete(args) {
  const id = args._[0];
  if (!id) return fail(args.json, 'Usage: todo-cli.js complete <id>');
  const today = engine.todayString();

  let result;
  store.withLock(() => {
    const tasks = store.readTasks();
    const task = tasks.find(t => t.id === id);
    if (!task) { result = { error: `No task with id ${id}` }; return; }
    if (task.autoKind === 'deploy') { result = { error: `"${task.name}" deploys to the live dashboard when ticked, so only Alex can tick it, signed in to the dashboard.` }; return; }
    const r = automation.completeLocked(tasks, task, { source: 'cli' });   // same path as the dashboard: history, rules, queue
    result = r.status !== 200 ? { error: r.body.error } : task.type === 'recurring' ? { task: r.body } : r.body;
  });

  if (result.error) return fail(args.json, result.error);
  output(args.json, result, r => console.log(r.task ? `Completed "${r.task.name}" — next due ${r.task.nextDue}.` : `Completed "${r.completedEntry.name}".`));
}

// claim <id> --device X: a task listing several computers goes to the first that starts it. Under the store lock, X
// must be in its `devices`; the task then needs X alone. Already X's: no change. Another device's, or X not listed: refused.
function cmdClaim(args) {
  const id = args._[0], dev = typeof args.device === 'string' ? args.device.trim().toLowerCase() : '';
  if (!id || !dev) return fail(args.json, 'Usage: todo-cli.js claim <id> --device X');
  let result;
  store.withLock(() => {
    const tasks = store.readTasks();
    const task = tasks.find(t => t.id === id);
    if (!task) { result = { error: `No task with id ${id}` }; return; }
    if (task.device === dev && !(task.devices && task.devices.length)) { result = { task }; return; }   // already ours: no-op
    if (!(task.devices && task.devices.includes(dev))) {
      result = { error: task.device ? `"${task.name}" is already claimed by ${task.device}, not ${dev}.` : `"${task.name}" doesn't list ${dev} (${(task.devices || []).join(', ') || 'no computers'}).` };
      return;
    }
    task.device = dev;
    delete task.devices;
    task.notes = `${task.notes ? task.notes + '\n' : ''}Claimed by ${dev}, ${new Date().toISOString()}`;
    task.updatedAt = new Date().toISOString();
    store.writeTasks(tasks);
    result = { task };
  });
  if (result.error) return fail(args.json, result.error);
  output(args.json, result.task, t => console.log(`Claimed "${t.name}" (${t.id}) for ${t.device}.`));
}

function cmdToday(args) {
  const today = engine.todayString();
  const rolled = store.withLock(() => {
    const tasks = store.readTasks();
    const { tasks: newTasks, changed } = engine.rollForward(tasks, today);
    if (changed) store.writeTasks(newTasks);
    return newTasks;
  });
  const awake = engine.withoutWaiting(args.all ? rolled : rolled.filter(ownedByAlex));   // tasks waiting on another open task stay out of the day view (still in `list`)
  const view = engine.buildView(args.device ? awake.filter(deviceFilter(args)) : awake, today);
  const response = { pastDue: view.pastDue, today: view.today, upcoming: view.upcoming, generatedFor: today };
  if (view.flagged && view.flagged.length) response.flagged = view.flagged;
  // A device's session start (CLAUDE.md § Session start) needs its undated items too, not just what's due.
  if (args.device) {
    const shown = new Set([...view.pastDue, ...view.today, ...view.upcoming].map(t => t.id));
    response.undated = awake.filter(deviceFilter(args)).filter(t => t.type === 'backlog' && !shown.has(t.id));
  }

  output(args.json, response, v => {
    const printSection = (label, items) => {
      if (!items.length) return;
      console.log(`\n## ${label}`);
      for (const t of items) {
        const due = t.nextDue || t.dueDate || '';
        console.log(`- [ ] ${t.name} (${t.project})${due ? ' ' + due : ''}${t.dueTime ? ' ' + t.dueTime : ''}`);
      }
    };
    printSection('PAST DUE', v.pastDue);
    printSection('Today', v.today);
    printSection('Upcoming', v.upcoming);
    if (v.undated) printSection('No due date (this device)', v.undated);
    if (!v.pastDue.length && !v.today.length && !v.upcoming.length && !(v.undated && v.undated.length)) console.log('Nothing due.');
  });
}

// automation: list queued and dead automation jobs. automation retry <jobId>: run a dead one again, once its cause is fixed.
function cmdAutomation(args) {
  const [sub, id] = args._;
  if (!sub) {
    const { queue, dead } = automation.status();
    return output(args.json, { queue, dead }, () => {
      const line = (j, why) => console.log(`${j.id}  ${j.key}  attempts ${j.attempts}${why ? '  ' + why : ''}`);
      console.log(`Queued: ${queue.length}`);
      queue.forEach(j => line(j, j.lastError));
      console.log(`Dead: ${dead.length}`);
      dead.forEach(j => line(j, j.why));
    });
  }
  if (sub !== 'retry' || !id) return fail(args.json, 'Usage: todo-cli.js automation [retry <jobId>]');
  const r = store.withLock(() => automation.retryDead(id));
  if (r.error) return fail(args.json, r.error);
  if (r.result === 'dead') process.exitCode = 1;
  output(args.json, r, () => console.log(r.result === 'done' ? `Retried ${r.job.key}: done.`
    : r.result === 'queued' ? `Retried ${r.job.key}: it failed again (${r.why}). It is queued and the server will retry it.`
      : `Retried ${r.job.key}: it is dead again (${r.why}).`));
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));

  try {
    switch (cmd) {
      case 'add': return cmdAdd(args);
      case 'list': return cmdList(args);
      case 'complete': return cmdComplete(args);
      case 'claim': return cmdClaim(args);
      case 'today': return cmdToday(args);
      case 'automation': return cmdAutomation(args);
      default:
        process.stderr.write(
          'Usage: todo-cli.js <add|list|complete|claim|today|automation> [...args] [--json]\n' +
          '  add --project P --type recurring|scheduled|backlog --name N [--due YYYY-MM-DD] [--next-due YYYY-MM-DD] [--frequency "..."] [--time "8:00pm"] [--device mac|adaone|adatwo|mac,adaone|any] [--waits-for TASK_ID] [--release-business-days N] [--then-name "next task" [--then-days N]] [--priority High|Medium|Low] [--notes "..."] [--skippable true|false] [--end-date YYYY-MM-DD] [--added YYYY-MM-DD]\n' +
          '  list [--project P] [--type T] [--all]   (--all: include other users\' tasks; today takes --all too)\n' +
          '  complete <id>\n' +
          '  claim <id> --device X   (a task listing several computers goes to the first that claims it)\n' +
          '  today\n' +
          '  automation [retry <jobId>]   (list queued and dead automation jobs, or run a dead one again)\n'
        );
        process.exitCode = 1;
    }
  } catch (err) {
    fail(args.json, err.message);
  }
}

main();
