'use strict';
// Runs one entry of the script registry (data/scripts.json) for POST /api/scripts/run.
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_CHARS = 1024 * 1024;   // per stream

// Ids of scripts currently running; a second run of the same id is refused unless allowParallel.
const running = new Set();

// Keeps the first MAX_OUTPUT_CHARS of a stream and drains the rest.
function collect(stream) {
  let text = '';
  let cut = false;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    const room = MAX_OUTPUT_CHARS - text.length;
    if (chunk.length > room) cut = true;
    if (room > 0) text += chunk.slice(0, room);
  });
  return () => (cut ? `${text}\n[output truncated]` : text);
}

// Calls reply(result) exactly once. A `command` entry runs in a shell; otherwise `cmd file ...args`.
// The script gets its own process group, so a timeout also kills whatever it started.
function runScript(script, customArgs, reply) {
  const trackId = script.id !== undefined && script.id !== null && !script.allowParallel ? script.id : null;
  if (trackId !== null) {
    if (running.has(trackId)) return reply({ success: false, alreadyRunning: true, error: 'Already running', stdout: '', stderr: 'Already running' });
    running.add(trackId);
  }
  const startTime = Date.now();
  const command = script.command;
  const timeoutMs = Number.isFinite(script.timeoutMs) && script.timeoutMs > 0
    ? Math.min(script.timeoutMs, 2147483647)   // larger delays make setTimeout fire at once
    : DEFAULT_TIMEOUT_MS;
  let replied = false;
  let timer = null;
  const send = result => {
    if (replied) return;
    replied = true;
    if (trackId !== null) running.delete(trackId);
    clearTimeout(timer);
    reply({ ...result, durationMs: Date.now() - startTime });
  };

  let proc;
  try {
    if (command) {
      proc = spawn(command, { shell: true, detached: true });
    } else {
      const args = customArgs && customArgs.length ? customArgs : (script.defaultArgs || []);
      proc = spawn(script.cmd, [script.file, ...args], { cwd: path.dirname(script.file), detached: true });
    }
  } catch (err) {
    return send({ success: false, error: err.message, stdout: '', stderr: err.message });
  }

  const stdout = collect(proc.stdout);
  const stderr = collect(proc.stderr);

  proc.on('error', err => send({ success: false, error: err.message, stdout: stdout(), stderr: stderr() || err.message }));

  proc.on('close', code => {
    const success = code === 0;
    if (!command) return send({ success, exitCode: code, stdout: stdout(), stderr: stderr() });
    send({ success, stdout: stdout(), stderr: stderr() || (success ? '' : `Command failed: ${command}\n`) });
  });

  timer = setTimeout(() => {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch (e) { /* already gone, or never started */ }
    // Something that left the group may still hold the pipes open, so don't wait for 'close'.
    proc.stdout.destroy();
    proc.stderr.destroy();
    const message = `Script timed out after ${timeoutMs / 1000}s`;
    const errText = stderr();
    send({ success: false, timedOut: true, error: message, stdout: stdout(), stderr: errText ? `${errText}\n${message}` : message });
  }, timeoutMs);
}

module.exports = { runScript, DEFAULT_TIMEOUT_MS, MAX_OUTPUT_CHARS };
