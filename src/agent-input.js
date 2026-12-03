'use strict';
/*
 * agent-input.js — input checks for the agent session rename and chat routes (fb-1795838490253).
 * Each check returns { value } when the input is usable, or { error } with the message for a 400.
 */
const MAX_NAME_CHARS = 80;
const MAX_PROMPT_CHARS = 50000;

// A session name is trimmed, then cut to MAX_NAME_CHARS (by code point, so an emoji is never split).
function sessionName(name) {
  if (typeof name !== 'string') return { error: 'Name must be text.' };
  const value = Array.from(name.trim()).slice(0, MAX_NAME_CHARS).join('').trim();
  return value ? { value } : { error: 'Name cannot be empty.' };
}

// A chat prompt is returned trimmed. Too long is refused rather than cut, so nothing is silently lost.
function chatPrompt(prompt) {
  if (prompt === undefined || prompt === null) return { error: 'Prompt is required' };
  if (typeof prompt !== 'string') return { error: 'Prompt must be text.' };
  const value = prompt.trim();
  if (!value) return { error: 'Prompt is required' };
  if (value.length > MAX_PROMPT_CHARS) return { error: `Prompt is too long (${value.length} characters; the limit is ${MAX_PROMPT_CHARS}).` };
  return { value };
}

module.exports = { sessionName, chatPrompt, MAX_NAME_CHARS, MAX_PROMPT_CHARS };
