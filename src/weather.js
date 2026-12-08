'use strict';
/*
 * weather.js — current conditions from wttr.in. The service fails now and then, so the last good answer for a
 * place is kept in memory and served (for up to 3 hours) when a new request to it fails. A good answer under
 * 10 minutes old is served without asking again, and a request that takes longer than 5 s counts as failed.
 */
const MAX_STALE_MS = 3 * 60 * 60 * 1000;
const FRESH_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;
const MAX_PLACES = 50;

function create({ fetchImpl = (url, opts) => fetch(url, opts), clock = Date.now, timeoutMs = TIMEOUT_MS } = {}) {
  const lastGood = new Map();   // query -> { at, weather }

  async function fetchWeather(q, signal) {
    const response = await fetchImpl(`https://wttr.in/${encodeURIComponent(q)}?format=j1`, { signal });
    if (!response.ok) throw new Error(`Weather API failed: ${response.statusText}`);
    const data = await response.json();
    const current = data.current_condition[0];
    return {
      temp_c: current.temp_C,
      temp_f: current.temp_F,
      condition: current.weatherDesc[0].value.trim(),
      icon: current.weatherIconUrl ? current.weatherIconUrl[0].value : ''
    };
  }

  return async function currentWeather(q) {
    const fresh = lastGood.get(q);
    if (fresh && clock() - fresh.at < FRESH_MS) return fresh.weather;
    let timer;
    try {
      // The signal aborts a real fetch; the race also covers a fetch (or body read) that ignores it.
      const timedOut = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Weather API timed out after ${timeoutMs} ms`)), timeoutMs);
      });
      const weather = await Promise.race([fetchWeather(q, AbortSignal.timeout(timeoutMs)), timedOut]);
      lastGood.delete(q);
      lastGood.set(q, { at: clock(), weather });
      if (lastGood.size > MAX_PLACES) lastGood.delete(lastGood.keys().next().value);
      return weather;
    } catch (err) {
      const saved = lastGood.get(q);
      if (saved && clock() - saved.at <= MAX_STALE_MS) return saved.weather;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}

module.exports = { create, MAX_STALE_MS, FRESH_MS };
