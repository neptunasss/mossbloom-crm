'use strict';

// What the workshop sees: each card joined with its order, and the headline counts.
const db = require('../database');

const STAGES = ['gauta', 'laukia', 'gaminama', 'paruosta', 'issista', 'pristatyta', 'atsaukta'];
const UNFINISHED = ['gauta', 'laukia', 'gaminama', 'paruosta'];
const DEFAULT_CHECKLIST = ['Paruoštas rėmas ir pagrindas', 'Suklijuotos samanos', 'Patikrinta kokybė', 'Supakuota'];
const DEFAULT_ARCHIVE_DAYS = 14;

const vilniusDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vilnius' }).format(d);
const minusDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback; } catch { return fallback; } };

const archiveDays = () => parse(db.prepare("SELECT value FROM settings WHERE key = 'production_prefs'").get()?.value, {}).archive_days || DEFAULT_ARCHIVE_DAYS;

function saveArchiveDays(value) {
  const days = Math.round(Number(value));
  if (!(days >= 1 && days <= 365)) return null;
  db.prepare("INSERT INTO settings (key, value) VALUES ('production_prefs', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ archive_days: days }));
  return days;
}

// Stores name the same option in their own language
const SIZE_KEY = /^(pa_)?(dydis|size|st[øo]rrelse|gr(ö|oe)(ß|ss)e|maat|afmeting|taille|izm[ēe]r|storlek)/i;
const FRAME_KEY = /(r[eė]mel|ramme|rahmen|frame|lijst|kleur|cadre|r[āa]mj)/i;
const HIDDEN_KEY = /^_|gift.?card|^pw_/i;

function itemOptions(item) {
  const out = { size: '', frame: '', other: [] };
  for (const m of item?.meta_data || []) {
    const key = String(m.display_key || m.key || '');
    const value = m.display_value ?? m.value;
    if (HIDDEN_KEY.test(String(m.key || '')) || typeof value === 'object' || value === '' || value == null) continue;
    if (SIZE_KEY.test(key)) out.size = String(value);
    else if (FRAME_KEY.test(key)) out.frame = String(value);
    else out.other.push(`${key}: ${value}`);
  }
  return out;
}

// Only what the product name actually says; an unknown stays blank
function sizeFromName(name) {
  const round = [...String(name).matchAll(/[ø⌀Ø]\s?(\d+(?:[.,]\d+)?)/g)].map(m => `ø${m[1]}`);
  if (round.length) return `${round.join(', ')} cm`;
  const flat = String(name).match(/\b(\d{2,3})\s?[x×]\s?(\d{2,3})\b/);
  return flat ? `${flat[1]}×${flat[2]} cm` : '';
}
const mossFromName = name => (/mix|mi[šs]r|misch/i.test(name) ? 'Mišrios samanos' : /pude|polster|kupst|ball moss/i.test(name) ? 'Kupstinės samanos' : '');

function paymentOf(order, status) {
  if (status === 'refunded') return 'Grąžinta';
  if (status === 'cancelled') return 'Atšaukta';
  if (status === 'failed') return 'Nepavyko';
  if (order?.date_paid || status === 'processing' || status === 'completed') return 'Apmokėta';
  return status ? 'Neapmokėta' : '';
}

function enrich(row, cached, b2b) {
  const order = cached ? parse(cached.data, {}) : null;
  // cards made before line ids were kept are matched by the product name
  const item = order?.line_items?.find(i => (row.line_item_id == null ? i.name === row.product_name : (i.id ?? 0) === row.line_item_id));
  const options = itemOptions(item);
  const person = a => a?.company || `${a?.first_name || ''} ${a?.last_name || ''}`.trim();
  const ship = order?.shipping;
  return {
    ...row,
    customer_name: row.customer_name || person(order?.billing) || person(order?.shipping) || b2b?.customer_name || '',
    product_size: row.product_size || options.size || sizeFromName(row.product_name || ''),
    frame_color: row.frame_color || options.frame,
    moss_type: row.moss_type || mossFromName(row.product_name || ''),
    options: options.other,
    customer_note: order?.customer_note || '',
    payment: order ? paymentOf(order, cached.status) : b2b ? (b2b.status === 'paid' ? 'Apmokėta' : 'Neapmokėta') : '',
    shipping: order ? {
      method: order.shipping_lines?.[0]?.method_title || '',
      recipient: person(ship) || person(order.billing),
      address: [ship?.address_1, ship?.address_2, ship?.postcode, ship?.city, ship?.country].filter(Boolean).join(', '),
      phone: ship?.phone || order.billing?.phone || '',
    } : null,
    checklist: parse(row.checklist, null) || DEFAULT_CHECKLIST.map(text => ({ text, done: false })),
    manual: !row.order_id,
  };
}

function list({ period = 30, today = vilniusDate() } = {}) {
  const orders = new Map(db.prepare(`
    SELECT o.store_id, CAST(o.order_id AS TEXT) AS order_id, o.status, o.data FROM orders_cache o
    WHERE EXISTS (SELECT 1 FROM production_queue p WHERE p.store_id = o.store_id AND p.order_id = CAST(o.order_id AS TEXT))
  `).all().map(o => [`${o.store_id}:${o.order_id}`, o]));
  const b2b = new Map(db.prepare('SELECT id, customer_name, status FROM b2b_orders').all().map(o => [String(o.id), o]));
  const files = new Map(db.prepare('SELECT production_id, COUNT(*) c FROM order_files WHERE production_id IS NOT NULL GROUP BY production_id')
    .all().map(f => [f.production_id, f.c]));

  const days = archiveDays();
  const archiveBefore = minusDays(today, days);
  const items = db.prepare("SELECT * FROM production_queue ORDER BY COALESCE(NULLIF(due_date, ''), '9999'), id").all().map(row => {
    const card = enrich(row, orders.get(`${row.store_id}:${row.order_id}`), row.store_id === 'b2b' ? b2b.get(row.order_id) : null);
    card.stage = STAGES.includes(row.stage) ? row.stage : 'gauta';
    // a delivery date is only shown when it was recorded; archiving may fall back to when the card was moved
    const left = (row.delivered_at || row.stage_changed_at || row.updated_at || '').slice(0, 10);
    card.archived = card.stage === 'pristatyta' && left !== '' && left < archiveBefore;
    card.late = UNFINISHED.includes(card.stage) && !!row.due_date && row.due_date < today;
    card.files = files.get(row.id) || 0;
    return card;
  });

  return { items, summary: summarise(items, { period, today }), archive_days: days, today,
    assignees: [...new Set(items.map(i => i.assignee).filter(Boolean))].sort() };
}

function summarise(items, { period, today }) {
  const count = test => items.filter(test).length;
  const since = minusDays(today, period);
  // an order is ready to send when nothing of it is still being made
  const orders = new Map();
  for (const c of items) {
    if (c.stage === 'atsaukta') continue;
    const key = c.order_id ? `${c.store_id}:${c.order_id}` : `card:${c.id}`;
    const o = orders.get(key) || { ready: 0, open: 0 };
    if (c.stage === 'paruosta') o.ready++;
    else if (UNFINISHED.includes(c.stage)) o.open++;
    orders.set(key, o);
  }
  return {
    waiting: count(c => c.stage === 'gauta' || c.stage === 'laukia'),
    making: count(c => c.stage === 'gaminama'),
    ready: count(c => c.stage === 'paruosta'),
    late: count(c => c.late),
    to_send: [...orders.values()].filter(o => o.ready && !o.open).length,
    delivered: count(c => c.stage === 'pristatyta' && (c.delivered_at || '').slice(0, 10) >= since),
    delivered_undated: count(c => c.stage === 'pristatyta' && !c.delivered_at),
    period,
  };
}

module.exports = { STAGES, UNFINISHED, list, saveArchiveDays, itemOptions, sizeFromName, mossFromName, vilniusDate };
