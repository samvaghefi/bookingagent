'use strict';
const log = require('./log');

/**
 * Background jobs, run inside the web server on timers.
 *
 * Safe with more than one server instance (and during Render's deploy overlap,
 * when the old and new servers both run): every job only changes a row if it is
 * still in the state the job expects, so two runs can never both act on it.
 *   - reminders: claimed (reminder_sent false → true) before the text is sent
 *   - walk-in no-shows: only 'notified' entries are moved to 'no_show'
 */

const { sendDueReminders } = require('./reminderService');
const queueService = require('./queueService');

const JOBS = [
  { name: 'walk-in no-shows', everyMs: 60_000, run: () => queueService.autoExpireNoShows() },
  { name: 'appointment reminders', everyMs: 3_600_000, run: () => sendDueReminders() },
];

function runSafely(job) {
  return Promise.resolve()
    .then(job.run)
    .catch(err => log.error(`job "${job.name}" failed:`, err.message));
}

let timers = [];
function start() {
  if (timers.length) return;
  timers = JOBS.map(job => setInterval(() => runSafely(job), job.everyMs));
}

function stop() {
  timers.forEach(clearInterval);
  timers = [];
}

module.exports = { start, stop, JOBS, runSafely };
