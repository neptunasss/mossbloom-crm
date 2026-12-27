'use strict';

// Customer inbox for the five store mailboxes (not the cold-outreach inbox).

const mail = {
  store: 'all', view: 'important', search: '', threads: [], more: false, total: 0, counts: {}, selected: new Set(), templates: [],
  boxes: [], telegram: {}, thread: null, threadId: null, images: false,
  reply: null, timer: null,
};

const mailStore = id => window.STORE_LIST.find(s => s.id === id) || { name: id, label: '?', color: '#888', flag: '' };
const mailWhen = iso => new Date(iso).toLocaleString('lt-LT', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const mailPerson = a => (a.name ? `${a.name} <${a.email}>` : a.email);

const MAIL_SECTIONS = [
  ['important', 'Svarbūs laiškai'], ['all', 'Visi laiškai'], ['awaiting', 'Laukia atsakymo'], ['waiting', 'Laukiama kliento'],
  null,
  ['b2b', 'Verslo užklausos'], ['custom', 'Individualūs užsakymai'], ['supplier', 'Tiekėjai'], ['order', 'Užsakymai ir pristatymas'],
  null,
  ['auto', 'Automatiniai'], ['spam', 'Šlamštas'], ['snoozed', 'Atidėti'], ['starred', 'Pažymėti'], ['sent', 'Išsiųsti'], ['archive', 'Archyvas'],
];
const CATEGORY_NAME = {
  customer: 'Klientas', b2b: 'Verslo užklausa', custom: 'Individualus užsakymas', supplier: 'Tiekėjas',
  order: 'Užsakymas / pristatymas', auto: 'Automatinis', warmup: 'Apšildymas', spam: 'Šlamštas',
};

function initMail() {
  renderSections();
  loadMailboxes().then(loadThreads);
}

function renderSections() {
  document.getElementById('mail-sections').innerHTML = MAIL_SECTIONS.map(s => {
    if (!s) return '<div class="ib-gap"></div>';
    const n = mail.counts[s[0]];
    return `<button type="button" class="ib-section${mail.view === s[0] ? ' active' : ''}" onclick="setMailView('${s[0]}')"${mail.view === s[0] ? ' aria-current="true"' : ''}>
      <span>${s[1]}</span>${n ? `<b class="${s[0] === 'awaiting' ? 'hot' : ''}">${n}</b>` : ''}</button>`;
  }).join('');
}

async function loadCounts() {
  try {
    mail.counts = await api(`/api/inbox/counts?store=${mail.store}`);
    renderSections();
    // the sidebar counts unread conversations that matter, not every unread message
    const all = mail.store === 'all' ? mail.counts : await api('/api/inbox/counts');
    const badge = document.getElementById('mail-nav-badge');
    badge.textContent = all.important || 0;
    badge.hidden = !all.important;
  } catch {}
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
  loadCounts();

  const tab = (id, label, unread, color, title) => `
    <button class="seg-btn${mail.store === id ? ' active' : ''}" onclick="setMailStore('${id}')" title="${esc(title)}">
      ${color ? `<span class="tab-dot" style="background:${color}"></span>` : ''}${label}${unread ? ` <b>${unread}</b>` : ''}
    </button>`;
  document.getElementById('mail-stores').innerHTML =
    tab('all', 'Visos', 0, null, `Visos dėžutės, ${total} neskaitytų laiškų`) +
    mail.boxes.map(b => {
      const s = mailStore(b.store_id);
      const problem = !b.configured ? ' ⚪' : b.error ? ' ⚠️' : '';
      const title = !b.configured ? `${b.address}: neprijungta (${b.passwordVar})` : b.error ? `${b.address}: ${b.error}` : b.address;
      return tab(b.store_id, `${s.label}${problem}`, 0, s.color, title);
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
    mail.total = data.total;
    if (!append) mail.selected = new Set([...mail.selected].filter(id => mail.threads.some(t => t.id === id)));
    renderThreadList();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function renderThreadList() {
  renderBulkBar();
  const el = document.getElementById('mail-list');
  if (!mail.threads.length) {
    el.innerHTML = `<div class="mail-empty">${mail.search ? 'Nieko nerasta' : 'Šiame skyriuje laiškų nėra'}</div>`;
    return;
  }
  el.innerHTML = mail.threads.map(t => {
    const s = mailStore(t.store_id);
    return `<div class="ib-row${t.unread ? ' unread' : ''}${t.id === mail.threadId ? ' active' : ''}">
      <label class="ib-check"><input type="checkbox" aria-label="Pažymėti pokalbį" ${mail.selected.has(t.id) ? 'checked' : ''} onchange="toggleSelected(${t.id}, this.checked)"></label>
      <button type="button" class="ib-open" onclick="openThread(${t.id})">
        <span class="ib-line"><span class="ib-who">${esc(t.who)}${t.count > 1 ? ` <i>${t.count}</i>` : ''}</span><span class="ib-date">${mailWhen(t.date)}</span></span>
        <span class="ib-subject">${t.flagged ? '★ ' : ''}${esc(t.subject || '(be temos)')}</span>
        <span class="ib-snippet">${esc(t.snippet)}</span>
        <span class="ib-tags">
          <span class="ib-tag"><span class="tab-dot" style="background:${s.color}"></span>${s.label}</span>
          <span class="ib-tag cat-${t.category}">${CATEGORY_NAME[t.category]}</span>
          ${t.priority === 'high' ? '<span class="ib-tag hot">Svarbu</span>' : ''}
          ${t.awaiting ? '<span class="ib-tag wait">Laukia atsakymo</span>' : ''}
          ${t.resolved ? '<span class="ib-tag">Išspręsta</span>' : ''}
          ${t.snoozedUntil ? `<span class="ib-tag">Iki ${mailWhen(t.snoozedUntil)}</span>` : ''}
          ${t.attachments ? '<span class="ib-tag">Priedai</span>' : ''}
        </span>
      </button>
    </div>`;
  }).join('') + (mail.more ? `<button type="button" class="mb-btn ghost mb-more" onclick="loadThreads(true)">Rodyti daugiau (${mail.threads.length} iš ${mail.total})</button>` : '');
}

// ── Bulk actions ─────────────────────────────────────────────────────────────

function renderBulkBar() {
  const n = mail.selected.size;
  const all = document.getElementById('mail-select-all');
  all.checked = !!n && n === mail.threads.length;
  all.indeterminate = !!n && n < mail.threads.length;
  document.getElementById('mail-bulk').hidden = !n;
  document.getElementById('mail-bulk-count').textContent = n ? `Pažymėta: ${n}` : 'Pažymėti visus';
}

function toggleSelected(id, on) {
  if (on) mail.selected.add(id); else mail.selected.delete(id);
  renderBulkBar();
}

function selectAllThreads(on) {
  mail.selected = new Set(on ? mail.threads.map(t => t.id) : []);
  renderThreadList();
}

async function bulkAction(action, value) {
  const ids = [...mail.selected];
  if (!ids.length) return;
  if (action === 'spam' && !confirm(`Perkelti ${ids.length} pokalbius į šlamštą ir ateityje šiuos siuntėjus laikyti šlamštu? Laiškai netrinami.`)) return;
  try {
    await api('/api/inbox/bulk', { method: 'POST', body: JSON.stringify({ ids, action, value }) });
    mail.selected.clear();
    closeThread();
    await loadMailboxes();
    await loadThreads();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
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
    el.innerHTML = '<div class="mail-empty">Pasirinkite pokalbį</div>';
    document.querySelector('.ib-layout').classList.remove('reading');
    return;
  }
  document.querySelector('.ib-layout').classList.add('reading');
  const s = mailStore(t.store_id);
  const st = t.state;
  const starred = t.messages.some(m => m.flagged);
  const archived = t.messages.some(m => m.folder === 'archive');
  const c = t.contact;
  const hasHtml = t.messages.some(m => m.body_html);
  const btn = (label, onclick, cls = 'ghost') => `<button type="button" class="mb-btn ${cls}" onclick="${onclick}">${label}</button>`;
  const orderRef = o => `${o.store_id}:${o.order_id}`;

  el.innerHTML = `
    <div class="ib-actions">
      <button type="button" class="mb-btn ghost mail-back" onclick="closeThread()">← Sąrašas</button>
      ${btn('Atsakyti', 'composeReply(false)', '')}
      ${st.resolved_at ? btn('Atnaujinti pokalbį', "threadAction('reopen')") : btn('Išspręsta', "threadAction('resolve')")}
      <select class="ib-select" aria-label="Atidėti" onchange="snoozeThread(this.value)">
        <option value="">${st.snoozed_until ? 'Atidėta iki ' + mailWhen(st.snoozed_until) : 'Atidėti…'}</option>
        <option value="3h">3 valandoms</option><option value="1d">Iki rytojaus ryto</option><option value="3d">3 dienoms</option><option value="7d">Savaitei</option>
        ${st.snoozed_until ? '<option value="off">Grąžinti dabar</option>' : ''}
      </select>
      ${btn(st.priority === 'high' ? 'Nuimti svarbą' : 'Svarbu', `threadAction('priority', '${st.priority === 'high' ? 'normal' : 'high'}')`)}
      ${st.category === 'spam' ? btn('Ne šlamštas', "threadAction('notspam')") : btn('Šlamštas', "threadAction('spam')")}
      ${btn(archived ? 'Grąžinti iš archyvo' : 'Archyvuoti', `threadAction('${archived ? 'unarchive' : 'archive'}')`)}
      <select class="ib-select" aria-label="Daugiau veiksmų" onchange="moreAction(this)">
        <option value="">Daugiau…</option>
        <option value="all">Atsakyti visiems</option><option value="forward">Persiųsti</option>
        <option value="unread">Pažymėti neskaitytu</option><option value="star">${starred ? 'Nuimti žvaigždutę' : 'Pažymėti žvaigždute'}</option>
        ${c.email ? '<option value="block">Blokuoti siuntėją</option><option value="block-domain">Blokuoti domeną</option><option value="allow">Visada leisti siuntėją</option>' : ''}
        ${hasHtml && !mail.images ? '<option value="images">Rodyti paveikslėlius</option>' : ''}
      </select>
    </div>
    <div class="ib-reading">
      <div class="ib-conversation">
        <h3 class="mail-title">${esc(t.messages[0].subject || '(be temos)')}</h3>
        <div class="ib-filed">
          <span class="ib-tag"><span class="tab-dot" style="background:${s.color}"></span>${s.name}</span>
          <select class="ib-select" aria-label="Kategorija" onchange="threadAction('category', this.value)">
            ${Object.entries(CATEGORY_NAME).map(([k, v]) => `<option value="${k}"${k === st.category ? ' selected' : ''}>${v}</option>`).join('')}
          </select>
          <span class="ib-reason">${esc(st.reason || '')}</span>
        </div>
        ${t.messages.map(m => `
          <article class="mail-message${m.direction === 'out' ? ' out' : ''}">
            <div class="ib-line">
              <span class="ib-who">${esc(mailPerson({ name: m.from_name, email: m.from_email }))}</span>
              <span class="ib-date">${mailWhen(m.date)}</span>
            </div>
            <div class="mail-to">Kam: ${esc(m.to_list.map(a => a.email).join(', '))}${m.cc_list.length ? ` · Kopija: ${esc(m.cc_list.map(a => a.email).join(', '))}` : ''}</div>
            ${m.body_html ? mailFrame(m.body_html) : `<pre class="mail-text">${esc(m.body_text)}</pre>`}
            ${m.attachments.filter(a => !a.inline || a.size > 20000).map(a => `<a class="mail-chip" href="/api/inbox/messages/${m.id}/attachments/${a.index}">${esc(a.name)} (${Math.ceil(a.size / 1024)} KB)</a>`).join(' ')}
          </article>`).join('')}
      </div>
      <aside class="ib-context" aria-label="Kliento informacija">
        <section>
          <h4>Klientas</h4>
          <p class="ib-strong">${esc(c.client?.company || c.client?.name || c.name || c.email)}</p>
          <p class="ib-muted">${esc(c.email)}</p>
          ${c.client ? '' : btn('Sukurti klientą', 'createClientFromMail()')}
          ${c.orders.length ? btn('Kliento istorija', 'openCustomerFromMail()') : ''}
        </section>
        <section>
          <h4>Užsakymai</h4>
          ${c.orders.map(o => `<p>${mailStore(o.store_id).label} #${o.order_id} · ${esc(STATUS_LT[o.status] || o.status)} · ${esc(o.total)} ${esc(o.currency)}</p>`).join('')}
          ${c.b2b.map(o => `<p>B2B ${esc(o.order_date)} · €${o.amount}</p>`).join('')}
          ${c.orders.length || c.b2b.length ? '' : '<p class="ib-muted">Šis adresas dar nieko nepirko.</p>'}
          <label class="ib-muted">Susietas užsakymas
            <input class="ib-input" list="mail-order-options" value="${esc(st.order_ref || '')}" placeholder="pvz. mossbloom_dk:9564" onchange="threadAction('link-order', this.value)">
          </label>
          <datalist id="mail-order-options">${c.orders.map(o => `<option value="${esc(orderRef(o))}">`).join('')}</datalist>
        </section>
        <section>
          <h4>B2B galimybės</h4>
          ${c.deals.map(d => `<p>${esc(d.description.slice(0, 60))} · €${d.amount}</p>`).join('')}
          ${btn('Sukurti B2B galimybę', 'createDealFromMail()')}
        </section>
        <section>
          <h4>Užduotys</h4>
          ${t.tasks.map(x => `<p class="${x.status === 'completed' ? 'ib-muted' : ''}">${esc(x.title)}${x.due_date ? ' · ' + x.due_date : ''}</p>`).join('')}
          ${btn('Sukurti užduotį', 'taskFromMail()')}
        </section>
        <section>
          <h4>Vidinės pastabos</h4>
          ${t.notes.map(n => `<div class="ib-note"><p>${esc(n.text)}</p><button type="button" aria-label="Ištrinti pastabą" onclick="deleteNote(${n.id})">✕</button></div>`).join('')}
          <textarea class="ib-input" id="mail-note-text" rows="3" aria-label="Nauja pastaba" placeholder="Matoma tik komandai"></textarea>
          ${btn('Pridėti pastabą', 'addNote()')}
        </section>
      </aside>
    </div>`;
}

const STATUS_LT = {
  processing: 'vykdomas', completed: 'įvykdytas', 'on-hold': 'sulaikytas', pending: 'neapmokėtas',
  cancelled: 'atšauktas', refunded: 'grąžintas', failed: 'nepavykęs',
};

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

async function threadAction(action, value) {
  const id = mail.threadId;
  try {
    await api(`/api/inbox/threads/${id}/action`, { method: 'POST', body: JSON.stringify({ action, value }) });
    // filing it elsewhere or putting it aside clears the reading pane
    if (['spam', 'resolve', 'snooze', 'archive', 'unarchive', 'unread'].includes(action)) closeThread();
    else await openThread(id);
    await loadMailboxes();
    await loadThreads();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function snoozeThread(choice) {
  if (!choice) return;
  if (choice === 'off') return threadAction('unsnooze');
  const until = new Date();
  if (choice === '3h') until.setHours(until.getHours() + 3);
  else {
    until.setDate(until.getDate() + parseInt(choice, 10));
    until.setHours(8, 0, 0, 0);
  }
  threadAction('snooze', until.toISOString());
}

function moreAction(select) {
  const choice = select.value;
  select.value = '';
  const email = mail.thread.contact.email;
  if (choice === 'all') composeReply(true);
  if (choice === 'forward') composeForward();
  if (choice === 'images') showMailImages();
  if (choice === 'unread') threadAction('unread');
  if (choice === 'star') threadAction(mail.thread.messages.some(m => m.flagged) ? 'unstar' : 'star');
  if (choice === 'block') addRule('block', email);
  if (choice === 'block-domain') addRule('block', email.split('@')[1]);
  if (choice === 'allow') addRule('allow', email);
}

async function addRule(kind, value) {
  if (kind === 'block' && !confirm(`Visus laiškus iš „${value}“ laikyti šlamštu? Laiškai netrinami, taisyklę galima panaikinti nustatymuose.`)) return;
  try {
    await api('/api/inbox/rules', { method: 'POST', body: JSON.stringify({ kind, value }) });
    toast(kind === 'block' ? `Užblokuota: ${value}` : `Visada leidžiama: ${value}`, 'success');
    await openThread(mail.threadId);
    await loadMailboxes();
    await loadThreads();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function createFromMail(url, body, done) {
  const id = mail.threadId;
  try {
    await api(url, { method: 'POST', body: JSON.stringify(body) });
    toast(done, 'success');
    await openThread(id);
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

function createClientFromMail() {
  const c = mail.thread.contact;
  createFromMail('/api/clients', { name: c.name || c.email, email: c.email, type: mail.thread.state.category === 'b2b' ? 'b2b' : 'b2c' }, 'Klientas sukurtas');
}

function createDealFromMail() {
  const t = mail.thread;
  const c = t.contact;
  createFromMail('/api/deals', {
    customer_name: c.client?.company || c.name || c.email, customer_email: c.email, store_id: t.store_id,
    description: t.messages[0].subject || 'Užklausa el. paštu', status: 'lead',
  }, 'B2B galimybė sukurta');
}

function addNote() {
  const text = document.getElementById('mail-note-text').value.trim();
  if (text) createFromMail(`/api/inbox/threads/${mail.threadId}/notes`, { text }, 'Pastaba pridėta');
}

async function deleteNote(noteId) {
  if (!confirm('Ištrinti pastabą?')) return;
  await api(`/api/inbox/notes/${noteId}`, { method: 'DELETE' });
  await openThread(mail.threadId);
}

// ── Reply templates ──────────────────────────────────────────────────────────

async function loadTemplates() {
  mail.templates = (await api('/api/inbox/templates')).templates;
  document.getElementById('mail-template').innerHTML = '<option value="">Įterpti šabloną…</option>'
    + mail.templates.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
}

function insertTemplate(select) {
  const template = mail.templates.find(t => t.id === Number(select.value));
  select.value = '';
  if (!template) return;
  const area = document.getElementById('mail-form').elements.text;
  area.value = template.body + area.value;
  area.focus();
}

async function saveTemplate() {
  // everything above the signature and quoted text is the reusable part
  const form = document.getElementById('mail-form');
  const signature = signatureFor(form.elements.store_id.value);
  const typed = form.elements.text.value;
  const body = (signature && typed.includes(signature) ? typed.slice(0, typed.indexOf(signature)) : typed).trim();
  if (!body) return toast('Pirma parašykite šablono tekstą', 'error');
  const name = prompt('Šablono pavadinimas');
  if (!name) return;
  await api('/api/inbox/templates', { method: 'POST', body: JSON.stringify({ name, body }) });
  await loadTemplates();
  toast('Šablonas išsaugotas', 'success');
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
  loadTemplates().catch(() => {});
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
  mail.selected.clear();
  closeThread();
  renderMailTabs();
  loadThreads();
}

function setMailView(view) {
  mail.view = view;
  mail.selected.clear();
  renderSections();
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

async function openMailSettings() {
  const [{ rules }] = await Promise.all([api('/api/inbox/rules'), loadTemplates()]);
  document.getElementById('mail-settings-body').innerHTML = `
    <p>${mail.telegram.configured ? 'Telegram prijungtas.' : 'Telegram neprijungtas: Railway reikia TELEGRAM_BOT_TOKEN ir TELEGRAM_CHAT_ID.'}</p>
    <label><input type="checkbox" id="mail-hide-auto" ${mail.telegram.hideAutomated ? 'checked' : ''}> Nesiųsti pranešimų apie automatinius WooCommerce ir sistemos laiškus</label>
    ${mail.boxes.map(b => `
      <div class="form-group mail-setting" data-store="${b.store_id}">
        <label>${mailStore(b.store_id).flag} ${b.address}</label>
        <label><input type="checkbox" class="mail-notify" ${b.notify ? 'checked' : ''}> Telegram pranešimai</label>
        <textarea class="mail-signature" rows="4">${esc(b.signature)}</textarea>
      </div>`).join('')}
    <h4>Siuntėjų taisyklės</h4>
    ${rules.length ? rules.map(r => `<p class="ib-rule"><span>${r.kind === 'block' ? 'Blokuojama' : 'Leidžiama'}: <b>${esc(r.value)}</b></span><button type="button" class="mb-btn ghost" onclick="removeMailItem('rules', ${r.id})">Panaikinti</button></p>`).join('') : '<p class="ib-muted">Taisyklių nėra.</p>'}
    <h4>Atsakymų šablonai</h4>
    ${mail.templates.length ? mail.templates.map(t => `<p class="ib-rule"><span>${esc(t.name)}</span><button type="button" class="mb-btn ghost" onclick="removeMailItem('templates', ${t.id})">Ištrinti</button></p>`).join('') : '<p class="ib-muted">Šablonų nėra. Parašykite atsakymą ir spauskite „Išsaugoti kaip šabloną“.</p>'}`;
  document.getElementById('mail-settings').hidden = false;
}

async function removeMailItem(kind, id) {
  if (!confirm(kind === 'rules' ? 'Panaikinti taisyklę?' : 'Ištrinti šabloną?')) return;
  await api(`/api/inbox/${kind}/${id}`, { method: 'DELETE' });
  await openMailSettings();
  await loadThreads();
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
