'use strict';

// EUR conversion. A past sale uses that day's ECB rate from fx_rates; a currency
// with no known rate is reported as unconverted, never treated as euros.
const axios = require('axios');
const db = require('../database');

const FALLBACK = 7.46; // 1 EUR = 7.46 DKK (pegged)
const HISTORY = ['DKK', 'SEK', 'NOK', 'PLN', 'GBP', 'USD'];

let cache = { rates: { DKK: FALLBACK }, fetchedAt: 0 };
let table = null;

async function getDkkPerEur() {
  if (Date.now() - cache.fetchedAt < 24 * 60 * 60 * 1000) return cache.rates.DKK;
  try {
    const res = await axios.get('https://api.exchangerate-api.com/v4/latest/EUR', { timeout: 5000 });
    if (res.data?.rates?.DKK > 0) cache = { rates: res.data.rates, fetchedAt: Date.now() };
  } catch (err) {
    console.error(`[FX] Rate fetch failed, keeping last known rates: ${err.message}`);
  }
  // Don't retry for 24h even on failure
  cache.fetchedAt = Date.now();
  return cache.rates.DKK;
}

const load = () => {
  table = new Map();
  for (const r of db.prepare('SELECT date, currency, rate FROM fx_rates').all()) table.set(`${r.currency}|${r.date}`, r.rate);
};

/** The rate published on that day or the closest earlier one (weekends, holidays). */
function historicalRate(currency, date) {
  if (!date) return null;
  if (!table) load();
  const day = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  for (let back = 0; back < 8; back++) {
    const hit = table.get(`${currency}|${day.toISOString().slice(0, 10)}`);
    if (hit) return hit;
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return null;
}

/** Amount in EUR, or null when the currency cannot be converted. */
function toEur(amount, currency, dkkRate, date) {
  const code = String(currency || 'EUR').toUpperCase();
  if (code === 'EUR') return amount;
  const rate = historicalRate(code, date) || (code === 'DKK' ? dkkRate || cache.rates.DKK : cache.rates[code]);
  return rate > 0 ? amount / rate : null;
}

/** Fill fx_rates from the European Central Bank series (only dates are sent). */
async function syncHistory(from = '2025-01-01') {
  const last = db.prepare('SELECT MAX(date) AS d FROM fx_rates').get().d;
  const start = last && last > from ? last : from;
  const res = await axios.get(`https://api.frankfurter.app/${start}..`, { params: { from: 'EUR', to: HISTORY.join(',') }, timeout: 20000 });
  const insert = db.prepare('INSERT OR REPLACE INTO fx_rates (date, currency, rate) VALUES (?, ?, ?)');
  let n = 0;
  db.transaction(() => {
    for (const [date, rates] of Object.entries(res.data?.rates || {})) {
      for (const [currency, rate] of Object.entries(rates)) { insert.run(date, currency, rate); n++; }
    }
  })();
  table = null;
  return n;
}

/** Last fetched rate, for code that cannot await */
const currentRate = () => cache.rates.DKK;

module.exports = { getDkkPerEur, currentRate, toEur, syncHistory, FALLBACK };
