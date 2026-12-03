'use strict';
/*
 * weather.js — current conditions from wttr.in. The service fails now and then, so the last good answer for a
 * place is kept in memory and served (for up to 3 hours) when a new request to it fails.
 */
const MAX_STALE_MS = 3 * 60 * 60 * 1000;
const MAX_PLACES = 50;

function create({ fetchImpl = (url) => fetch(url), clock = Date.now } = {}) {
  const lastGood = new Map();   // query -> { at, weather }

  return async function currentWeather(q) {
    try {
      const response = await fetchImpl(`https://wttr.in/${encodeURIComponent(q)}?format=j1`);
      if (!response.ok) throw new Error(`Weather API failed: ${response.statusText}`);
      const data = await response.json();
      const current = data.current_condition[0];
      const weather = {
        temp_c: current.temp_C,
        temp_f: current.temp_F,
        condition: current.weatherDesc[0].value.trim(),
        icon: current.weatherIconUrl ? current.weatherIconUrl[0].value : ''
      };
      lastGood.delete(q);
      lastGood.set(q, { at: clock(), weather });
      if (lastGood.size > MAX_PLACES) lastGood.delete(lastGood.keys().next().value);
      return weather;
    } catch (err) {
      const saved = lastGood.get(q);
      if (saved && clock() - saved.at <= MAX_STALE_MS) return saved.weather;
      throw err;
    }
  };
}

module.exports = { create, MAX_STALE_MS };
