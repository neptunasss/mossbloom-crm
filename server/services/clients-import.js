'use strict';

const db = require('../database');

function importClientsFromOrders() {
  // ── B2C: unique emails from WC orders ──────────────────────────────────────
  const insB2c = db.prepare(`
    INSERT OR IGNORE INTO clients (name, email, country, type, source)
    VALUES (?, ?, ?, 'b2c', 'woocommerce')
  `);
  const updCountry = db.prepare(`
    UPDATE clients SET country = ? WHERE lower(email) = lower(?) AND (country IS NULL OR country = '')
  `);

  const rows = db.prepare(`
    SELECT customer_email, customer_name, data
    FROM orders_cache
    WHERE customer_email IS NOT NULL AND customer_email != ''
      AND (hidden IS NULL OR hidden = 0)
    ORDER BY date_created DESC
  `).all();

  // known addresses, including merged ones and other capitalisations, never become new clients
  const seen = new Set(db.prepare('SELECT email, alt_emails FROM clients').all()
    .flatMap(r => [r.email, ...r.alt_emails.split(',')]).filter(Boolean).map(e => e.toLowerCase()));
  let wcCount = 0;
  for (const row of rows) {
    let country = '';
    try {
      const order = JSON.parse(row.data);
      country = order.billing?.country || order.billing_country || '';
    } catch {}
    if (seen.has(row.customer_email.toLowerCase())) {
      // Still try to fill missing country for existing records
      if (country) updCountry.run(country, row.customer_email);
      continue;
    }
    seen.add(row.customer_email.toLowerCase());
    insB2c.run(row.customer_name || '', row.customer_email, country);
    if (country) updCountry.run(country, row.customer_email);
    wcCount++;
  }

  // ── B2B: only names a person has confirmed (sheet notes are not client names) ──
  let b2bCount = 0;
  const b2bRows = db.prepare("SELECT DISTINCT customer_name FROM b2b_orders WHERE name_locked = 1 AND status != 'cancelled'").all();
  for (const row of b2bRows) {
    const name = (row.customer_name || '').trim();
    if (!name) continue;
    if (!db.prepare("SELECT id FROM clients WHERE name = ? AND type = 'b2b'").get(name)) {
      db.prepare("INSERT INTO clients (name, type, source) VALUES (?, 'b2b', 'b2b')").run(name);
      b2bCount++;
    }
  }

  console.log(`[clients] imported: ${wcCount} B2C (WC), ${b2bCount} B2B`);
  return { wc: wcCount, b2b: b2bCount };
}

module.exports = { importClientsFromOrders };
