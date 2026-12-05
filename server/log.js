'use strict';

/**
 * Server logging. Use log.info / log.warn / log.error (never console.* in server/).
 *
 * In production (Render) each call prints ONE JSON line:
 *   {"level":"error","msg":"❌ Webhook error: …","stack":"…"}
 * so a message never splits over several lines, Render's log search can filter on
 * "level":"error", and an Error's stack stays attached to its message.
 * Elsewhere (local runs, tests) the arguments go straight to console, unchanged,
 * so tests that spy on console still see the same calls.
 */

const util = require('util');

const JSON_LOGS = process.env.NODE_ENV === 'production';
const METHOD = { info: 'log', warn: 'warn', error: 'error' };

function line(level, args) {
  const entry = { level, msg: util.format(...args) };
  const err = args.find(a => a instanceof Error);
  if (err && err.stack) entry.stack = err.stack;
  return JSON.stringify(entry);
}

function make(level) {
  return (...args) => {
    if (JSON_LOGS) console[METHOD[level]](line(level, args));
    else console[METHOD[level]](...args);
  };
}

module.exports = { info: make('info'), warn: make('warn'), error: make('error'), _line: line };
