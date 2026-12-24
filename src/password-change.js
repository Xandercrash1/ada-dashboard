// POST /api/me/password handler. The current-password check goes through checkPassword (the same
// rate limiters as /api/login and /api/console/unlock), so it can't be used to guess the password.
function create({ checkPassword, getClientIp, ownerName, userStore }) {
  return function changePassword(req, res) {
    const name = ownerName(req);
    const { current, next: nextPw } = req.body || {};
    if (!userStore) return res.status(400).json({ error: 'Current password is incorrect.' });
    const r = checkPassword(getClientIp(req), name, String(current || ''));
    if (!r.ok) {
      if (r.status === 429) return res.status(429).json({ error: r.error });
      return res.status(400).json({ error: r.status === 401 ? 'Current password is incorrect.' : r.error });
    }
    try { userStore.update(name, { password: nextPw }); res.json({ ok: true, relogin: true }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  };
}

module.exports = { create };
