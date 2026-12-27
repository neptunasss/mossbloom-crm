'use strict';

// Optional Telegram reminders: once the day before a task is due, once when overdue.
const db = require('../database');
const telegram = require('./telegram');
const notifications = require('./notifications');
const { today } = require('./accounting-stats');

const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hourInVilnius = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vilnius', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

async function sendDue({ hour = hourInVilnius() } = {}) {
  if (!telegram.configured || hour < 8 || hour >= 20) return 0;
  const now = today();
  const tomorrow = new Date(Date.parse(now) + 86400000).toISOString().slice(0, 10);
  const kinds = [
    { column: 'overdue_reminded_at', title: '⚠️ <b>Vėluojanti užduotis</b>', where: 'due_date < ?', arg: now },
    { column: 'reminded_at', title: '⏰ <b>Artėja užduoties terminas</b>', where: 'due_date BETWEEN ? AND ?', arg: [now, tomorrow] },
  ];
  let sent = 0;
  for (const k of kinds) {
    const tasks = db.prepare(`SELECT * FROM todos WHERE status = 'pending' AND remind = 1 AND ${k.column} IS NULL AND ${k.where} LIMIT 20`)
      .all(...[].concat(k.arg));
    for (const t of tasks) {
      notifications.enqueue('task', `task:${t.id}:${k.column}:${t.due_date}`,
        [`${k.title}\n${esc(t.title)}\nTerminas: ${t.due_date}`, notifications.link('view=todos')].filter(Boolean).join('\n'),
        { storeId: t.store_id });
      db.prepare(`UPDATE todos SET ${k.column} = datetime('now') WHERE id = ?`).run(t.id);
      sent++;
    }
  }
  await notifications.flush();
  return sent;
}

module.exports = { sendDue };
