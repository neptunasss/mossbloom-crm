'use strict';

// Customer inbox for the five store mailboxes (not the cold-outreach inbox).

const mail = {
  store: 'all', view: 'inbox', search: '', threads: [], more: false,
  boxes: [], telegram: {}, thread: null, threadId: null, images: false,
  reply: null, timer: null,
};

const mailStore = id => window.STORE_LIST.find(s => s.id === id) || { name: id, label: '?', color: '#888', flag: '' };
const mailWhen = iso => new Date(iso).toLocaleString('lt-LT', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const mailPerson = a => (a.name ? `${a.name} <${a.email}>` : a.email);

function initMail() {
  loadMailboxes().then(loadThreads);
}

async function loadMailboxes() {
  try {
    const data = await api('/api/inbox/mailboxes');
    mail.boxes = data.mailboxes;
    mail.telegram = data.telegram;
    renderMailTabs();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function renderMailTabs() {
  const total = mail.boxes.reduce((s, b) => s + b.unread, 0);
  const badge = document.getElementById('mail-nav-badge');
  badge.textContent = total;
  badge.hidden = !total;

  const tab = (id, label, unread, color, title) => `
    <button class="seg-btn${mail.store === id ? ' active' : ''}" onclick="setMailStore('${id}')" title="${esc(title)}">
      ${color ? `<span class="tab-dot" style="background:${color}"></span>` : ''}${label}${unread ? ` <b>${unread}</b>` : ''}
    </button>`;
  document.getElementById('mail-stores').innerHTML =
    tab('all', 'Visos', total, null, 'Visos dėžutės') +
    mail.boxes.map(b => {
      const s = mailStore(b.store_id);
      const problem = !b.configured ? ' ⚪' : b.error ? ' ⚠️' : '';
      const title = !b.configured ? `${b.address}: neprijungta (${b.passwordVar})` : b.error ? `${b.address}: ${b.error}` : b.address;
      return tab(b.store_id, `${s.flag} ${s.label}${problem}`, b.unread, s.color, title);
    }).join('');

  const missing = mail.boxes.filter(b => !b.configured);
  const failing = mail.boxes.filter(b => b.configured && b.error);
  const note = document.getElementById('mail-note');
  note.hidden = !missing.length && !failing.length;
  note.textContent = [
    missing.length ? `Neprijungta: ${missing.map(b => b.address).join(', ')}. Railway kintamieji: ${missing.map(b => b.passwordVar).join(', ')}.` : '',
    ...failing.map(b => `${b.address}: ${b.error}.`),
  ].join(' ');
}

async function loadThreads(append = false) {
  const p = new URLSearchParams({ store: mail.store, view: mail.view, offset: append ? mail.threads.length : 0 });
  if (mail.search) p.set('search', mail.search);
  try {
    const data = await api(`/api/inbox/threads?${p}`);
    mail.threads = append ? [...mail.threads, ...data.threads] : data.threads;
    mail.more = data.more;
    renderThreadList();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function renderThreadList() {
  const el = document.getElementById('mail-list');
  if (!mail.threads.length) {
    el.innerHTML = '<div class="mail-empty">Laiškų nėra</div>';
    return;
  }
  el.innerHTML = mail.threads.map(t => {
    const s = mailStore(t.store_id);
    return `<div class="mail-row${t.unread ? ' unread' : ''}${t.id === mail.threadId ? ' active' : ''}" onclick="openThread(${t.id})">
      <div class="mail-row-top">
        <span class="acct-store-pill" style="background:${s.color}1a;color:${s.color}">${s.flag} ${s.label}</span>
        <span class="mail-who">${esc(t.who)}${t.count > 1 ? ` (${t.count})` : ''}</span>
        <span class="mail-date">${mailWhen(t.date)}</span>
      </div>
      <div class="mail-subject">${t.flagged ? '★ ' : ''}${t.attachments ? '📎 ' : ''}${esc(t.subject || '(be temos)')}</div>
      <div class="mail-snippet">${esc(t.snippet)}</div>
    </div>`;
  }).join('') + (mail.more ? '<button class="btn-secondary mail-more" onclick="loadThreads(true)">Rodyti daugiau</button>' : '');
}

async function openThread(id) {
  try {
    const data = await api(`/api/inbox/threads/${id}`);
    if (mail.threadId !== id) mail.images = false;
    mail.threadId = id;
    mail.thread = data;
    renderThread();
    renderThreadList();
    if (data.messages.some(m => m.direction === 'in' && !m.seen)) {
      // written back to the mail server, so phone and webmail agree
      await api(`/api/inbox/threads/${id}/action`, { method: 'POST', body: JSON.stringify({ action: 'read' }) });
      data.messages.forEach(m => { m.seen = 1; });
      await loadMailboxes();
      await loadThreads();
    }
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

/** Email HTML runs in a sandbox with no scripts; remote images load only on request. */
function mailFrame(html) {
  const img = mail.images ? 'data: https:' : 'data:';
  const doc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'"><base target="_blank"><style>body{font:14px system-ui,sans-serif;margin:8px;word-wrap:break-word}img{max-width:100%}</style>${html}`;
  return `<iframe class="mail-frame" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${esc(doc)}"></iframe>`;
}

function renderThread() {
  const el = document.getElementById('mail-thread');
  const t = mail.thread;
  if (!t) {
    el.innerHTML = '<div class="mail-empty">Pasirinkite laišką</div>';
    document.querySelector('.mail-layout').classList.remove('reading');
    return;
  }
  document.querySelector('.mail-layout').classList.add('reading');
  const s = mailStore(t.store_id);
  const starred = t.messages.some(m => m.flagged);
  const archived = t.messages.some(m => m.folder === 'archive');
  const c = t.contact;
  const hasHtml = t.messages.some(m => m.body_html);

  const related = [
    c.client ? `Klientas: ${esc(c.client.company || c.client.name || '')}` : '',
    ...c.orders.map(o => `<span class="mail-chip" onclick="openCustomerFromMail()">${mailStore(o.store_id).label} #${o.order_id} · ${esc(o.status)} · ${esc(o.total)} ${esc(o.currency)}</span>`),
    ...c.b2b.map(o => `<span class="mail-chip">B2B ${esc(o.order_date)} · €${o.amount}</span>`),
  ].filter(Boolean).join(' ');

  el.innerHTML = `
    <div class="mail-actions">
      <button class="btn-secondary mail-back" onclick="closeThread()">←</button>
      <button class="btn-primary" onclick="composeReply(false)">Atsakyti</button>
      <button class="btn-secondary" onclick="composeReply(true)">Atsakyti visiems</button>
      <button class="btn-secondary" onclick="composeForward()">Persiųsti</button>
      <button class="btn-secondary" onclick="threadAction('${archived ? 'unarchive' : 'archive'}')">${archived ? 'Grąžinti' : 'Archyvuoti'}</button>
      <button class="btn-secondary" onclick="threadAction('unread')">Neskaitytas</button>
      <button class="btn-secondary" onclick="threadAction('${starred ? 'unstar' : 'star'}')">${starred ? '★' : '☆'}</button>
      <button class="btn-secondary" onclick="taskFromMail()">+ Užduotis</button>
      ${hasHtml && !mail.images ? '<button class="btn-secondary" onclick="showMailImages()">Rodyti paveikslėlius</button>' : ''}
    </div>
    <h3 class="mail-title">${esc(t.messages[0].subject || '(be temos)')}</h3>
    <div class="mail-related"><span class="acct-store-pill" style="background:${s.color}1a;color:${s.color}">${s.flag} ${s.name}</span> ${related}</div>
    ${t.messages.map(m => `
      <div class="mail-message${m.direction === 'out' ? ' out' : ''}">
        <div class="mail-row-top">
          <span class="mail-who">${esc(mailPerson({ name: m.from_name, email: m.from_email }))}</span>
          <span class="mail-date">${mailWhen(m.date)}</span>
        </div>
        <div class="mail-to">Kam: ${esc(m.to_list.map(a => a.email).join(', '))}${m.cc_list.length ? ` · Kopija: ${esc(m.cc_list.map(a => a.email).join(', '))}` : ''}</div>
        ${m.body_html ? mailFrame(m.body_html) : `<pre class="mail-text">${esc(m.body_text)}</pre>`}
        ${m.attachments.filter(a => !a.inline || a.size > 20000).map(a => `<a class="mail-chip" href="/api/inbox/messages/${m.id}/attachments/${a.index}">📎 ${esc(a.name)} (${Math.ceil(a.size / 1024)} KB)</a>`).join(' ')}
      </div>`).join('')}`;
}

function closeThread() {
  mail.thread = null;
  mail.threadId = null;
  renderThread();
  renderThreadList();
}

function showMailImages() {
  mail.images = true;
  renderThread();
}

function openCustomerFromMail() {
  if (mail.thread?.contact.email) openCustomerPanel(mail.thread.contact.email);
}

async function threadAction(action) {
  try {
    await api(`/api/inbox/threads/${mail.threadId}/action`, { method: 'POST', body: JSON.stringify({ action }) });
    if (action === 'star' || action === 'unstar') await openThread(mail.threadId);
    else closeThread();
    await loadMailboxes();
    await loadThreads();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Compose ──────────────────────────────────────────────────────────────────

const signatureFor = storeId => mail.boxes.find(b => b.store_id === storeId)?.signature || '';

function openCompose({ storeId, to = '', cc = '', subject = '', quote = '', replyTo = null, forwardOf = null }) {
  const boxes = mail.boxes.filter(b => b.configured);
  if (!boxes.length) return toast('Nė viena pašto dėžutė dar neprijungta', 'error');
  const from = boxes.some(b => b.store_id === storeId) ? storeId : boxes[0].store_id;
  mail.reply = { replyTo, forwardOf, quote };

  const form = document.getElementById('mail-form');
  form.reset();
  const select = form.elements.store_id;
  select.innerHTML = boxes.map(b => `<option value="${b.store_id}">${b.address}</option>`).join('');
  select.value = from;
  select.disabled = !!(replyTo || forwardOf); // replies go out from the mailbox that received them
  form.elements.to.value = to;
  form.elements.cc.value = cc;
  form.elements.subject.value = subject;
  form.elements.text.value = `\n\n${signatureFor(from)}${quote}`;
  select.onchange = () => { form.elements.text.value = `\n\n${signatureFor(select.value)}${quote}`; };
  document.getElementById('mail-compose').hidden = false;
  form.elements[to ? 'text' : 'to'].focus();
  if (to) form.elements.text.setSelectionRange(0, 0);
}

function closeCompose() {
  document.getElementById('mail-compose').hidden = true;
}

const quoted = m => `\n\n${mailWhen(m.date)} ${mailPerson({ name: m.from_name, email: m.from_email })}:\n${(m.body_text || '').split('\n').map(l => '> ' + l).join('\n')}`;
const prefixed = (prefix, subject) => (new RegExp(`^\\s*${prefix}:`, 'i').test(subject) ? subject : `${prefix}: ${subject}`);

function composeReply(all) {
  const t = mail.thread;
  const last = [...t.messages].reverse().find(m => m.direction === 'in') || t.messages[t.messages.length - 1];
  const own = mail.boxes.find(b => b.store_id === t.store_id).address;
  const to = last.direction === 'in' ? [last.reply_to || last.from_email] : last.to_list.map(a => a.email);
  const cc = all
    ? [...last.to_list, ...last.cc_list].map(a => a.email).filter(e => e !== own && !to.includes(e))
    : [];
  openCompose({
    storeId: t.store_id, to: to.join(', '), cc: [...new Set(cc)].join(', '),
    subject: prefixed('Re', last.subject), quote: quoted(last), replyTo: last.id,
  });
}

function composeForward() {
  const last = mail.thread.messages[mail.thread.messages.length - 1];
  openCompose({ storeId: mail.thread.store_id, subject: prefixed('Fwd', last.subject), quote: quoted(last), forwardOf: last.id });
}

async function sendMail() {
  const form = document.getElementById('mail-form');
  const select = form.elements.store_id;
  const data = new FormData(form);
  data.set('store_id', select.value); // disabled fields are not included automatically
  if (mail.reply.replyTo) data.set('reply_to', mail.reply.replyTo);
  if (mail.reply.forwardOf) data.set('forward_of', mail.reply.forwardOf);

  const btn = document.getElementById('mail-send-btn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/inbox/send', { method: 'POST', body: data });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    closeCompose();
    toast(body.warning || 'Išsiųsta', body.warning ? 'error' : 'success');
    if (mail.threadId) await openThread(mail.threadId);
    await loadThreads();
  } catch (err) {
    toast('Nepavyko išsiųsti: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function taskFromMail() {
  const t = mail.thread;
  openTaskModal({
    title: `Atsakyti: ${t.messages[0].subject || t.contact.email}`,
    store_id: t.store_id, customer_email: t.contact.email, thread_id: mail.threadId,
  });
}

// ── Toolbar ──────────────────────────────────────────────────────────────────

function setMailStore(id) {
  mail.store = id;
  closeThread();
  renderMailTabs();
  loadThreads();
}

function setMailView(view, btn) {
  mail.view = view;
  document.querySelectorAll('[data-mail-view]').forEach(b => b.classList.toggle('active', b === btn));
  closeThread();
  loadThreads();
}

let mailSearchTimer = null;
function searchMail(value) {
  clearTimeout(mailSearchTimer);
  mailSearchTimer = setTimeout(() => { mail.search = value.trim(); loadThreads(); }, 300);
}

async function syncMail(btn) {
  btn.disabled = true;
  try {
    await api('/api/inbox/sync', { method: 'POST' });
    await loadMailboxes();
    await loadThreads();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

// ── Settings: signatures and Telegram ────────────────────────────────────────

function openMailSettings() {
  document.getElementById('mail-settings-body').innerHTML = `
    <p>${mail.telegram.configured ? 'Telegram prijungtas.' : 'Telegram neprijungtas: Railway reikia TELEGRAM_BOT_TOKEN ir TELEGRAM_CHAT_ID.'}</p>
    <label><input type="checkbox" id="mail-hide-auto" ${mail.telegram.hideAutomated ? 'checked' : ''}> Nesiųsti pranešimų apie automatinius WooCommerce ir sistemos laiškus</label>
    ${mail.boxes.map(b => `
      <div class="form-group mail-setting" data-store="${b.store_id}">
        <label>${mailStore(b.store_id).flag} ${b.address}</label>
        <label><input type="checkbox" class="mail-notify" ${b.notify ? 'checked' : ''}> Telegram pranešimai</label>
        <textarea class="mail-signature" rows="4">${esc(b.signature)}</textarea>
      </div>`).join('')}`;
  document.getElementById('mail-settings').hidden = false;
}

async function saveMailSettings() {
  try {
    await api('/api/inbox/settings', { method: 'PATCH', body: JSON.stringify({ hideAutomated: document.getElementById('mail-hide-auto').checked }) });
    for (const row of document.querySelectorAll('.mail-setting')) {
      await api(`/api/inbox/mailboxes/${row.dataset.store}`, {
        method: 'PATCH',
        body: JSON.stringify({ notify: row.querySelector('.mail-notify').checked, signature: row.querySelector('.mail-signature').value }),
      });
    }
    document.getElementById('mail-settings').hidden = true;
    toast('Išsaugota');
    await loadMailboxes();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// Unread count and new messages stay current while the app is open
setInterval(async () => {
  if (document.hidden) return;
  await loadMailboxes();
  if (state.currentView === 'mail' && mail.threads.length <= 50) await loadThreads();
}, 60000);
