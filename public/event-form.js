// event-form.js — turns the Home "Add event" form into an /api/agenda/events body and back.
// Dates and times in the form are Eastern, like the agenda list, whatever zone the device is in.
(function (root) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function wall(when) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(when)).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  }
  function toIso(date, time) {
    const want = Date.parse(`${date}T${time}:00Z`);
    let ms = want;
    for (let i = 0; i < 2; i++) { const w = wall(ms); ms += want - Date.parse(`${w.date}T${w.time}:00Z`); }
    return new Date(ms).toISOString();
  }
  const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  // spanDays: how many days later a longer event ends, kept when it is edited.
  // endsAt and location are always sent, so that clearing them on an edit clears them.
  function body({ title, date, start, end, allDay, location, sharedWith, spanDays = 0 }) {
    let startsAt, endsAt = '';
    if (allDay) {
      startsAt = toIso(date, '00:00');
      endsAt = toIso(addDays(date, spanDays || 1), '00:00');
    } else {
      startsAt = toIso(date, start);
      // An end earlier than the start is the next morning.
      if (end && (spanDays || end !== start)) endsAt = toIso(addDays(date, spanDays || (end < start ? 1 : 0)), end);
    }
    return { title: title.trim(), startsAt, endsAt, allDay: !!allDay, location: location.trim(), ...(sharedWith ? { sharedWith } : {}) };
  }

  // The form's starting values for an event from GET /api/agenda.
  function fields(ev) {
    const s = wall(ev.startsAt), e = wall(ev.endsAt);
    const days = Math.round((Date.parse(e.date) - Date.parse(s.date)) / 86400000);
    const long = ev.allDay || Date.parse(ev.endsAt) - Date.parse(ev.startsAt) >= 86400000;
    return { title: ev.title, date: s.date, allDay: !!ev.allDay, location: ev.location || '', spanDays: long ? days : 0,
      start: ev.allDay ? '' : s.time, end: ev.allDay || ev.endsAt === ev.startsAt ? '' : e.time };
  }

  const api = { body, fields };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.adaEventForm = api;
})(this);
