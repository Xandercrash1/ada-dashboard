'use strict';
/*
 * vps-claude-renewal.js — the next "CRITICAL: renew the VPS Claude sign-in" task is created when the current one is
 * checked off (Alex, 2026-12-22; ticket fb-1797968195192). The rule only guarantees a task exists: the due date is an
 * estimate, and the session that renews corrects it from `claude auth status` (loginExpiresAt) with a PATCH.
 * Fires for a completed task with autoKind 'vps-claude-renewal' OR a name starting with the NAME_PREFIX (the
 * hand-made one). Goes through upsertAutoTask, so a second run (or a second completion) never duplicates.
 * Safe to run twice.
 */
const PREFIX = 'CRITICAL: renew the VPS Claude sign-in';
const AUTO_KIND = 'vps-claude-renewal';
const LIFE_DAYS = 28;      // how long a sign-in lasts
const WARN_DAYS = 5;       // due this long before the estimated end
const DUE_IN_DAYS = LIFE_DAYS - WARN_DAYS;

const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const matches = (task) => !!task && (task.autoKind === AUTO_KIND || String(task.name || '').startsWith(PREFIX));

// The old notes minus anything that must not be handed on: the "add the next one by hand" instruction (the rule does
// that now) and earlier estimate lines. Then one fixed line telling the renewing session what is left to do.
function nextNotes(oldNotes) {
  const kept = String(oldNotes || '')
    .replace(/\s*On finishing:[^.]*\./g, '')
    .split('\n').filter((l) => !/^\s*Estimate:/i.test(l)).join('\n').trim();
  const lines = [kept,
    'On finishing: just check this task off; the next one is created automatically. Do NOT add one by hand.',
    'Estimate: the due date and the end date in the name are estimates (sign-in life about 28 days, due 5 days before). The session that renews should correct the due date and the name from `claude auth status` loginExpiresAt with a PATCH on this task.'];
  return lines.filter(Boolean).join('\n');
}

function rule(task, tasks, ctx) {
  if (!matches(task)) return undefined;
  const due = addDays(ctx.today, DUE_IN_DAYS);
  const ends = addDays(ctx.today, LIFE_DAYS);
  return ctx.upsertAutoTask(tasks, AUTO_KIND, null, {
    type: 'scheduled',
    name: `${PREFIX} (ends about ${ends})`,
    project: task.project || 'AI Server',
    priority: task.priority || 'High',
    device: null, devices: ['any'],
    notes: nextNotes(task.notes),
    dueDate: due,
  }, ctx);
}

module.exports = { rule, matches, nextNotes, AUTO_KIND, PREFIX, DUE_IN_DAYS };
