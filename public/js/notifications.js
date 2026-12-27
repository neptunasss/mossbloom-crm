'use strict';

// Telegram notification choices and delivery history.

const NOTIFY_STATUS = { pending: 'Laukia', sending: 'Siunčiama', sent: 'Išsiųsta', failed: 'Nepavyko', skipped: 'Nesiųsta', digest: 'Į santrauką', summarised: 'Santraukoje' };
const WEEKDAYS = ['Pirmadienis', 'Antradienis', 'Trečiadienis', 'Ketvirtadienis', 'Penktadienis', 'Šeštadienis', 'Sekmadienis'];
const notifyDate = v => new Date(v.includes('T') ? v : v.replace(' ', 'T') + 'Z').toLocaleString('lt-LT', { timeZone: 'Europe/Vilnius', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

async function initNotifications() {
  const root = document.getElementById('notify-root');
  try {
    renderNotifySettings(await api('/api/notifications'));
  } catch (err) {
    root.innerHTML = `<div class="mail-empty">Nepavyko įkelti: ${esc(err.message)}</div>`;
  }
}

function renderNotifySettings({ configured, events, prefs, history }) {
  const root = document.getElementById('notify-root');
  const label = Object.fromEntries(events.map(e => [e.id, e.label]));
  const option = (value, text, current) => `<option value="${value}"${value === current ? ' selected' : ''}>${text}</option>`;
  const stores = window.STORE_LIST;

  root.innerHTML = `
    ${configured ? '' : '<div class="mb-alert"><span>Telegram neprijungtas: Railway reikia TELEGRAM_BOT_TOKEN ir TELEGRAM_CHAT_ID.</span></div>'}
    <form id="notify-form" class="nt-grid" onsubmit="return false">
      <section class="nt-card">
        <h3>Įvykiai</h3>
        ${events.map(e => `<label class="nt-row"><span>${esc(e.label)}</span>
          <select class="ib-select" data-event="${e.id}">
            ${option('now', 'Iš karto', prefs.events[e.id])}
            ${['daily', 'weekly'].includes(e.id) ? '' : option('digest', 'Santraukoje', prefs.events[e.id])}
            ${option('off', 'Išjungta', prefs.events[e.id])}
          </select></label>`).join('')}
        <p class="ib-muted">Šlamštas, naujienlaiškiai, automatiniai ir seni laiškai niekada nesiunčiami.</p>
      </section>
      <div>
        <section class="nt-card">
          <h3>Parduotuvės</h3>
          ${stores.map(s => `<label class="nt-row"><span><span class="tab-dot" style="background:${s.color}"></span> ${s.name}</span>
            <input type="checkbox" data-store="${s.id}" ${prefs.muted.includes(s.id) ? '' : 'checked'}></label>`).join('')}
        </section>
        <section class="nt-card">
          <h3>Laikas (Vilniaus)</h3>
          <label class="nt-row"><span>Tylos valandos (gedimai siunčiami visada)</span><input type="checkbox" name="quiet-on" ${prefs.quiet.on ? 'checked' : ''}></label>
          <label class="nt-row"><span>Nuo</span><input class="ib-select" type="time" name="quiet-from" value="${prefs.quiet.from}"></label>
          <label class="nt-row"><span>Iki</span><input class="ib-select" type="time" name="quiet-to" value="${prefs.quiet.to}"></label>
          <label class="nt-row"><span>Dienos santrauka</span><input class="ib-select" type="time" name="daily" value="${prefs.daily.time}"></label>
          <label class="nt-row"><span>Savaitės santrauka</span><span>
            <select class="ib-select" name="weekly-day" aria-label="Savaitės diena">${WEEKDAYS.map((d, i) => option(String(i + 1), d, String(prefs.weekly.day))).join('')}</select>
            <input class="ib-select" type="time" name="weekly-time" aria-label="Savaitės santraukos laikas" value="${prefs.weekly.time}"></span></label>
        </section>
        <button type="button" class="mb-btn" onclick="saveNotifications()">Išsaugoti</button>
      </div>
    </form>
    <section class="nt-card">
      <h3>Istorija</h3>
      ${history.length ? `<div class="table-wrap"><table class="orders-table nt-history">
        <thead><tr><th>Laikas</th><th>Įvykis</th><th>Pranešimas</th><th>Būsena</th></tr></thead>
        <tbody>${history.map(n => `<tr>
          <td>${notifyDate(n.sent_at || n.created_at)}</td>
          <td>${esc(label[n.event] || n.event)}</td>
          <td class="nt-text">${esc(n.body.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 160))}</td>
          <td>${NOTIFY_STATUS[n.status] || n.status}${n.error ? `<div class="ib-muted">${esc(n.error)}</div>` : ''}
            ${n.status === 'failed' ? `<button type="button" class="mb-btn ghost" onclick="retryNotification(${n.id})">Siųsti dar kartą</button>` : ''}</td>
        </tr>`).join('')}</tbody></table></div>` : '<p class="ib-muted">Pranešimų dar nebuvo.</p>'}
    </section>`;
}

async function saveNotifications() {
  const form = document.getElementById('notify-form');
  const value = name => form.elements[name].value;
  const body = {
    events: Object.fromEntries([...form.querySelectorAll('[data-event]')].map(s => [s.dataset.event, s.value])),
    muted: [...form.querySelectorAll('[data-store]')].filter(c => !c.checked).map(c => c.dataset.store),
    quiet: { on: form.elements['quiet-on'].checked, from: value('quiet-from'), to: value('quiet-to') },
    daily: { time: value('daily') },
    weekly: { day: Number(value('weekly-day')), time: value('weekly-time') },
  };
  try {
    await api('/api/notifications/prefs', { method: 'PUT', body: JSON.stringify(body) });
    toast('Išsaugota', 'success');
    await initNotifications();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

async function retryNotification(id) {
  try {
    await api(`/api/notifications/${id}/retry`, { method: 'POST' });
    await initNotifications();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}
