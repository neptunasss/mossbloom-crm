'use strict';

// Sorts customer-service conversations. Plain rules, each with a reason shown to
// the user; anything uncertain stays a customer conversation, so a real inquiry
// is never hidden on a guess. Nothing here deletes or moves a message.
const db = require('../database');
const STORES = require('../../public/js/stores');

// bump to re-sort the existing history after a rule change
const VERSION = '1';

const CATEGORIES = ['customer', 'b2b', 'custom', 'supplier', 'order', 'auto', 'warmup', 'spam'];
const HUMAN = ['customer', 'b2b', 'custom', 'supplier', 'order'];

const FREE_MAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|aol|gmx|web|proton|protonmail|mail|inbox|one|zoho|yandex|t-online|orange|free|wanadoo|ziggo|kpnmail)\.[a-z.]{2,6}$/;
const PLATFORMS = /(^|\.)(tiktok|ebay|wordpress|hostinger|trustpilot|facebook|facebookmail|meta|instagram|google|youtube|apple|pinterest|linkedin|paypal|stripe|microsoft|cloudflare|mailchimp|klarna|mollie|paysera)\.[a-z.]{2,6}$/;
const CARRIERS = /(^|\.)(dpd|omniva|lpexpress|postlt|post\.lt|postnord|gls-group|gls|dhl|ups|fedex|venipak|postnl|dao|bpost|colissimo|laposte|latvijaspasts)(\.[a-z.]{2,6})?$/;

const PHISHING = [
  /(gesetzlich erforderlich|legally required)[\s\S]{0,400}(daten|data)|persönlichen daten zu (über)?prüfen/i,
  /(tilbagebetaling|rückerstattung|terugbetaling|remboursement|your refund)[\s\S]{0,600}(log ind|log in|anmelden|inloggen|connectez|udbetaling)/i,
  /zahlung aktualisieren|sichern sie ihren .{0,20}plan|inkassovarsel|verify your account|account has been suspended|unsuccessful payment/i,
  /(policy|copyright) violation|(page|account) review request|securego/i,
  /(volksbank|consorbank|sparkasse|swedbank|luminor|nordea|danske bank)[^\n]{0,80}(wartung|sicherheit|security|aktualisier)/i,
];
const UNSUBSCRIBE = /unsubscri|abmelden|abbestellen|keine weiteren nachrichten|afmeld|uitschrijven|désabonn|se désinscrire|atsisakyti (naujienlaišk|prenumerat)|avregistrera|avprenumerera|atteikties|opt[ -]?out|don't want to (hear|receive)/i;
const OFFER = /\bseo\b|google (ranking|top page|first page)|top (page|rank)|web ?(site|shop)? ?(design|development|ideas|redesign)|app development|backlinks?|guest post|video ?(ad|reklam|werbung)|videoreklam|social media (marketing|management)|e-?mail[ -]marketing|marketing (agency|bureau|agentur)|virtual assistant|lead generation|boost (your )?(sales|traffic)|more (sales|customers)|mehr (umsatz|kunden|verkäufe)|flere (salg|kunder)|meer (te )?verko(pen|op)|plus de ventes|generate \$|for your store[^.]{0,40}commission|we (are|'re) (a )?(leading )?(manufacturer|factory|supplier)|(manufacturer|factory) (of|in) |source practical|buyer (invitation|list)|exhibition|trade ?show|sample kit|\bbei chatgpt\b|eure mails ab|conversion|organi(c|sches) (growth|wachstum)|youtube[ -]?(partner|growth)|online reputation|more leads|right person|are you the owner|who is (responsible|in charge)|er du (den )?ansvarlig|ansprechpartner|daugiau (pardavimų|klientų|užsakymų)|artificial (trees|plants|flowers)|panel (range|options)|source manufacturers/i;
const PITCH = [
  /i (came across|found|visited) your (store|shop|website|site)|ich (bin|habe) .{0,40}(gestoßen|entdeckt)|jeg (har kigget|faldt over)|ik kwam .{0,40} tegen|je suis tombé|aptikau jūsų/i,
  /your (store|shop|website)|eure[nm]? (shop|seite)|jeres (webshop|hjemmeside)|jullie (webshop|website)|jūsų (parduotuv|svetain)/i,
  /samarbejde|zusammenarbeit|samenwerking|partnership|collaborat|bendradarbiav|sadarbīb/i,
  /quick question|kurze frage|calendly|book a (call|meeting)|just following up|empfänger|newsletter/i,
];
const INTENT = /forespørg|tilbud|angebot (anfragen|für)|anfrage|demande|devis|offerte|aanvraag|price|quote|quotation|how much|kain(a|os|ų)|pasiūlym|užsakyti|norėč|domina|cena|piedāvāj|pris(et|er)?\b|offert|moss ?wall|mosvæg|mosbilled|mooswand|moosbild|mosschilder|mosmuur|moswand|tableau végétal|mur végétal|samanų|samanos|sūnu|mossvägg|mossa\b|akustik|paveiksl|vazon|logotip|kompozicij|gamyb/i;
const DIMENSIONS = /\b\d+([.,]\d+)?\s?(m|cm|mm)?\s?[x×]\s?[a-zæø]?\s?\d+([.,]\d+)?\s?(m|cm|mm)\b|\bø\s?\d{2,3}\s?cm|specialmål|sondermaß|nach maß|op maat|sur mesure|individual(us|ų|iais)? (užsakym|matmen)|custom (size|made|design)|special size|specialmått/i;
const CUSTOM_FORM = /nach maß|sur mesure|specialmål|op maat|custom|individual|pagal užsakym|pēc pasūtījuma|specialmått|anfrage|demande|forespørg|aanvraag|užklaus/i;
const ORDER_NOTICE = /#\s?\d{2,}|\(\d{3,}\)|\border\b|užsakym|\bordre\b|bestell|bestelling|bestilling|commande|pasūtīj/i;
const SUPPLIER = /purchase order|\bPO\s?#?\d{2,}|proforma|pro forma|packing list|delivery note|vores ordre|our order/i;
const SHIPPING = /tracking|shipment|parcel|siunt(a|os|ą)|pristaty|sendung|paket|forsendelse|pakke|colis|zending|delivery (update|notification)/i;

const lower = v => String(v || '').toLowerCase();
const domainOf = email => lower(email).split('@')[1] || '';
const ownDomains = () => new Set(STORES.map(s => domainOf(s.mailbox)));

/** The person behind a message: website forms are sent by the shop with the customer in Reply-To. */
function senderOf(m) {
  return lower(ownDomains().has(domainOf(m.from_email)) && m.reply_to ? m.reply_to : m.from_email);
}

/** Everything that is looked up once per run, not once per message. */
function context() {
  const set = sql => new Set(db.prepare(sql).all().map(r => lower(r.v)).filter(Boolean));
  // a company we have written to is a relationship, whoever there writes next
  const answered = new Set();
  for (const r of db.prepare("SELECT to_list FROM inbox_messages WHERE direction = 'out'").all()) {
    for (const a of JSON.parse(r.to_list)) if (!FREE_MAIL.test(domainOf(a.email))) answered.add(domainOf(a.email));
  }
  return {
    answered,
    own: ownDomains(),
    rules: db.prepare('SELECT * FROM inbox_rules').all(),
    outreachDomains: set('SELECT domain AS v FROM outreach_domains'),
    outreachAddresses: set('SELECT email AS v FROM outreach_mailboxes UNION SELECT email FROM outreach_warmup_seeds'),
    warmupIds: set('SELECT message_id AS v FROM outreach_warmup_messages WHERE message_id IS NOT NULL'),
    known: set(`SELECT customer_email AS v FROM orders_cache UNION SELECT email FROM clients
      UNION SELECT customer_email FROM b2b_orders UNION SELECT customer_email FROM custom_deals`),
  };
}

function ruleFor(rules, email, kind) {
  const domain = domainOf(email);
  return rules.find(r => r.kind === kind && r.match === 'email' && r.value === email)
    || rules.find(r => r.kind === kind && r.match === 'domain' && (domain === r.value || domain.endsWith(`.${r.value}`)));
}

/** @returns {[string, string]} category and the reason in plain words */
function categorize(messages, ctx = context()) {
  const incoming = messages.filter(m => m.direction === 'in');
  const replied = messages.some(m => m.direction === 'out');
  if (!incoming.length) return ['customer', 'Mūsų pradėtas pokalbis'];

  // automatic replies do not decide what a conversation is about
  const m = [...incoming].reverse().find(x => x.automated !== 'auto') || incoming[incoming.length - 1];
  const email = senderOf(m);
  const domain = domainOf(email);
  const subject = m.subject || '';
  // quoted history would repeat our own words
  const body = String(m.body_text || m.snippet || '').replace(/^>.*$/gm, '').slice(0, 6000);
  const text = `${subject}\n${body}`;

  if (ruleFor(ctx.rules, email, 'block')) return ['spam', `Siuntėjas užblokuotas: ${email}`];
  const allow = ruleFor(ctx.rules, email, 'allow');
  if (allow?.category) return [allow.category, 'Priskirta jūsų taisykle'];

  if (ctx.warmupIds.has(lower(m.message_id)) || ctx.outreachDomains.has(domain) || ctx.outreachAddresses.has(email)) {
    return ['warmup', 'Pašto dėžučių apšildymo laiškas iš aktyvios klientų paieškos'];
  }
  // sent by one of the shops: an order notice, a website form (customer in Reply-To) or a system mail
  if (ctx.own.has(domainOf(m.from_email))) {
    if (m.automated === 'woocommerce' || ORDER_NOTICE.test(subject)) return ['order', 'Parduotuvės pranešimas apie užsakymą'];
    if (CUSTOM_FORM.test(subject)) return ['custom', 'Individualaus užsakymo forma iš svetainės'];
    if (ctx.own.has(domain)) return ['auto', 'Automatinis parduotuvės laiškas'];
  }

  const engaged = replied || allow || ctx.known.has(email) || ctx.answered.has(domain);
  if (CARRIERS.test(domain)) {
    return UNSUBSCRIBE.test(body) ? ['auto', 'Siuntų tarnybos naujienlaiškis'] : ['order', 'Siuntų tarnybos pranešimas'];
  }
  if (!engaged) {
    if (PHISHING.some(re => re.test(text))) return ['spam', 'Įtartinas laiškas: prašo patvirtinti duomenis ar mokėjimą'];
    const offer = OFFER.test(text);
    const unsubscribe = UNSUBSCRIBE.test(body);
    if (PLATFORMS.test(domain)) return ['auto', 'Platformos pranešimas'];
    if (offer) return ['spam', 'Paslaugų ar prekių siūlymas, ne pirkėjo užklausa'];
    if (unsubscribe || m.automated === 'auto') return ['auto', unsubscribe ? 'Naujienlaiškis su atsisakymo nuoroda' : 'Automatinis laiškas'];
    if (PITCH.filter(re => re.test(text)).length >= 2 && !DIMENSIONS.test(text) && !/how much|price|kaina|pris\b|preis|prix|prijs/i.test(text)) {
      return ['spam', 'Komercinis pasiūlymas, ne pirkėjo užklausa'];
    }
  } else if (m.automated === 'auto' || (PLATFORMS.test(domain) && !replied)) {
    return ['auto', 'Automatinis laiškas'];
  }

  if (SUPPLIER.test(subject)) return ['supplier', 'Tiekimo ar gamybos užsakymas'];
  if (SHIPPING.test(subject) && !INTENT.test(text)) return ['order', 'Siuntos ar pristatymo tema'];
  if (DIMENSIONS.test(text)) return ['custom', 'Nurodyti matmenys ar nestandartinis gaminys'];
  const company = !FREE_MAIL.test(domain);
  if (INTENT.test(text)) return company ? ['b2b', 'Užklausa iš įmonės domeno'] : ['customer', 'Pirkėjo užklausa'];
  return ['customer', 'Neatpažinta — palikta matomoje vietoje'];
}

const threadRows = db.prepare('SELECT message_id, direction, from_email, reply_to, subject, snippet, body_text, automated FROM inbox_messages WHERE thread_id = ? ORDER BY date');

/** Re-sort one conversation. A choice made by hand is kept. */
function refresh(threadId, ctx) {
  const state = db.prepare('SELECT manual FROM inbox_threads WHERE thread_id = ?').get(threadId);
  if (state?.manual) return;
  const messages = threadRows.all(threadId);
  if (!messages.length) return;
  const [category, reason] = categorize(messages, ctx);
  db.prepare(`INSERT INTO inbox_threads (thread_id, category, reason) VALUES (?, ?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET category = excluded.category, reason = excluded.reason`).run(threadId, category, reason);
}

/** Sends nothing: notifications are decided only when a message first arrives. */
function reclassifyAll() {
  const ctx = context();
  const ids = db.prepare('SELECT DISTINCT thread_id FROM inbox_messages').all();
  db.transaction(() => { for (const { thread_id } of ids) refresh(thread_id, ctx); })();
  return ids.length;
}

function reclassifyIfOutdated() {
  if (db.prepare("SELECT value FROM settings WHERE key = 'triage_version'").get()?.value === VERSION) return 0;
  const n = reclassifyAll();
  db.prepare("INSERT INTO settings (key, value) VALUES ('triage_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(VERSION);
  return n;
}

/** Block or always allow a sender; the last choice for the same address wins. */
function setRule(kind, value, { category = null } = {}) {
  const v = lower(value).trim().replace(/^@/, '');
  if (!v) throw new Error('Nenurodytas adresas');
  const match = v.includes('@') ? 'email' : 'domain';
  const domain = match === 'email' ? domainOf(v) : v;
  if (ownDomains().has(domain)) throw new Error('Savo parduotuvių adresų blokuoti ar leisti nereikia');
  if (kind === 'block' && match === 'domain' && FREE_MAIL.test(v)) throw new Error(`${v} yra viešas pašto tiekėjas — blokuokite konkretų adresą`);
  db.prepare(`INSERT INTO inbox_rules (kind, match, value, category) VALUES (?, ?, ?, ?)
    ON CONFLICT(match, value) DO UPDATE SET kind = excluded.kind, category = excluded.category, created_at = datetime('now')`)
    .run(kind, match, v, category);
  return { kind, match, value: v };
}

module.exports = { CATEGORIES, HUMAN, categorize, context, refresh, reclassifyAll, reclassifyIfOutdated, setRule, senderOf, domainOf };
