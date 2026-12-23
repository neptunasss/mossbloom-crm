'use strict';

// Background job runner: one run of a job at a time, a bounded number of
// retries, and every outcome recorded in job_runs for the status page.
const db = require('../database');

const running = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function record(job, startedAt, ok, detail) {
  db.prepare("INSERT INTO job_runs (job, started_at, finished_at, ok, detail) VALUES (?, ?, datetime('now'), ?, ?)")
    .run(job, startedAt, ok ? 1 : 0, String(detail || '').slice(0, 2000));
  db.prepare('DELETE FROM job_runs WHERE job = ? AND id NOT IN (SELECT id FROM job_runs WHERE job = ? ORDER BY id DESC LIMIT 100)')
    .run(job, job);
}

/** A second call while the job is running gets the same promise, not a second run. */
function run(job, fn, { retries = 2, delays = [5000, 30000] } = {}) {
  if (running.has(job)) return running.get(job);
  const startedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const promise = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await fn();
        record(job, startedAt, true, JSON.stringify(result ?? {}));
        return result;
      } catch (err) {
        if (err.noRetry || attempt >= retries) {
          console.error(`[job:${job}] failed: ${err.message}`);
          record(job, startedAt, false, err.message);
          throw err;
        }
        await sleep(delays[Math.min(attempt, delays.length - 1)]);
      }
    }
  })().finally(() => running.delete(job));
  running.set(job, promise);
  return promise;
}

/** Run now (after delayMs) and then every intervalMs. Errors are logged, never thrown. */
function schedule(job, fn, intervalMs, delayMs = 3000, opts) {
  const tick = () => run(job, fn, opts).catch(() => {});
  setTimeout(tick, delayMs);
  setInterval(tick, intervalMs);
}

function status() {
  return db.prepare(`
    SELECT job, started_at, finished_at, ok, detail FROM job_runs
    WHERE id IN (SELECT MAX(id) FROM job_runs GROUP BY job) ORDER BY job
  `).all();
}

module.exports = { run, schedule, status };
