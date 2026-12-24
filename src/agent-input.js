'use strict';
/*
 * agent-input.js — input checks for the agent session rename and chat routes (fb-1795838490253).
 * Each check returns { value } when the input is usable, or { error } with the message for a 400.
 */
const MAX_NAME_CHARS = 80;
const MAX_PROMPT_CHARS = 50000;
const MAX_ASYNC_MESSAGE_CHARS = 20000;
const MAX_FROM_CHARS = 100;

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

// An async message (posted without a prompt) needs text within the limit. Too long is refused, not cut.
// `from` is kept only if it is a short string, otherwise it becomes null.
function asyncMessage(text, from) {
  if (text === undefined || text === null) return { error: 'text is required' };
  if (typeof text !== 'string') return { error: 'text must be text.' };
  const value = text.trim();
  if (!value) return { error: 'text is required' };
  if (value.length > MAX_ASYNC_MESSAGE_CHARS) return { error: `Message is too long (${value.length} characters; the limit is ${MAX_ASYNC_MESSAGE_CHARS}).` };
  const fromId = typeof from === 'string' && from.length > 0 && from.length <= MAX_FROM_CHARS ? from : null;
  return { value, from: fromId };
}

module.exports = { sessionName, chatPrompt, asyncMessage, MAX_NAME_CHARS, MAX_PROMPT_CHARS, MAX_ASYNC_MESSAGE_CHARS, MAX_FROM_CHARS };
