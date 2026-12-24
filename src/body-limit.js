// JSON body parsing with a small default limit (1 MB). Only routes that really take big JSON
// (images as base64, page content) get the large limit. Runs before auth, so keep the list short.
const express = require('express');

const SMALL = '1mb';
const BIG = '50mb';
const BIG_ROUTES = [
  /^\/api\/me\/avatar$/,
  /^\/api\/media\/upload$/,
  /^\/api\/pages\/[^/]+\/(?:images|content)$/,
  /^\/api\/user-projects\/[^/]+\/(?:image|photos|html|text)$/,
  /^\/api\/nutrition\/coach$/,
  /^\/api\/money\/import(?:\/|$)/,
];

function create() {
  const small = express.json({ limit: SMALL });
  const big = express.json({ limit: BIG });
  return (req, res, next) => {
    const p = String(req.path || '');
    return (BIG_ROUTES.some((re) => re.test(p)) ? big : small)(req, res, next);
  };
}

module.exports = { create, BIG_ROUTES, SMALL, BIG };
