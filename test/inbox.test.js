'use strict';
const test = require('node:test');
const assert = require('node:assert');
const MailComposer = require('nodemailer/lib/mail-composer');

// Fake IMAP server: folders of { uid, flags, source }
const folders = { INBOX: [], Sent: [], Archive: [], Junk: [], 'INBOX.Extra': [] };
let nextUid = 1;
class FakeImap {
  on() {}
  async connect() {}
  async logout() {}
  async list() { return [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' }, { path: 'Archive', specialUse: '\\Archive' }, { path: 'Junk', specialUse: '\\Junk' }, { path: 'INBOX.Extra' }]; }
  async getMailboxLock(path) {
    this.box = folders[path];
    this.mailbox = { uidValidity: 1n, exists: this.box.length, uidNext: nextUid };
    return { release() {} };
  }
  async *fetch() { for (const m of this.box) yield { uid: m.uid, flags: m.flags }; }
  async search() { return this.box.map(m => m.uid); }
  async fetchOne(uid) { return this.box.find(m => m.uid === Number(uid)); }
  async messageFlagsAdd(uids, f) { for (const m of this.pick(uids)) f.forEach(x => m.flags.add(x)); }
  async messageFlagsRemove(uids, f) { for (const m of this.pick(uids)) f.forEach(x => m.flags.delete(x)); }
  pick(uids) { const set = String(uids).split(',').map(Number); return this.box.filter(m => set.includes(m.uid)); }
  async messageMove(uids, path) {
    const uidMap = new Map();
    for (const m of this.pick(uids)) {
      this.box.splice(this.box.indexOf(m), 1);
      uidMap.set(m.uid, nextUid);
      folders[path].push({ ...m, uid: nextUid++ });
    }
    return { uidMap };
  }
  async append(path, source, flags) { folders[path].push({ uid: nextUid++, flags: new Set(flags), source }); }
}
require.cache[require.resolve('imapflow')] = { exports: { ImapFlow: FakeImap } };
const nodemailer = require('nodemailer');
const outbox = [];
nodemailer.createTransport = () => ({ sendMail: async m => { outbox.push(m); } });

const { db } = require('./helpers');
process.env.MOSSBLOOM_FR_MAIL_PASSWORD = 'test';
process.env.PUBLIC_URL = 'https://crm.example';
const inbox = require('../server/services/inbox');
const notify = require('../server/services/mail-notify');
const telegram = require('../server/services/telegram');
const sentToTelegram = [];

async function deliver(folder, mail, flags = []) {
  const source = await new MailComposer({ to: 'info@mossbloom.fr', date: new Date(), ...mail }).compile().build();
  folders[folder].push({ uid: nextUid++, flags: new Set(flags), source });
}
const sync = async () => { await inbox.syncMailbox('mossbloom_fr', { manual: true }); return notify.flush(); };
const count = (where = '1') => db.prepare(`SELECT COUNT(*) c FROM inbox_messages WHERE ${where}`).get().c;
const thread = subject => db.prepare('SELECT thread_id FROM inbox_messages WHERE subject = ? LIMIT 1').get(subject).thread_id;

test.before(() => {
  process.env.TELEGRAM_BOT_TOKEN = 't';
  process.env.TELEGRAM_CHAT_ID = '1';
  telegram.call = async (method, data) => { sentToTelegram.push(data.text); return {}; };
});

test('historical import does not notify, and spam is never imported', async () => {
  await deliver('INBOX', { from: 'Ancien <old@client.fr>', subject: 'Ancienne question', text: 'Bonjour' });
  await deliver('Junk', { from: 'spam@x.fr', subject: 'spam', text: 'spam' });
  await sync();
  assert.equal(count(), 1);
  assert.equal(sentToTelegram.length, 0);
});

test('one notification per new email, redacted, with a CRM link', async () => {
  await deliver('INBOX', { from: 'Zoé Lefèvre <zoe@client.fr>', subject: 'Demande de devis — ąčęėįšųūž æøå äöüß ëï éàç', text: 'Bonjour, mon IBAN FR76 3000 6000 0112 3456 7890 189 et carte 4111 1111 1111 1111', messageId: '<q1@client.fr>' });
  await deliver('INBOX', { from: 'wordpress@mossbloom.fr', subject: '[Mossbloom]: Nouvelle commande #1234', text: 'commande' });
  await sync();
  await sync();
  assert.equal(sentToTelegram.length, 1);
  assert.match(sentToTelegram[0], /MOSSBLOOM\.FR — Naujas laiškas/);
  assert.match(sentToTelegram[0], /Zoé Lefèvre/);
  assert.match(sentToTelegram[0], /ąčęėįšųūž æøå äöüß ëï éàç/);
  assert.match(sentToTelegram[0], /https:\/\/crm\.example\/\?mail=\d+/);
  assert.doesNotMatch(sentToTelegram[0], /4111 1111|3000 6000/);
  assert.equal(count(), 3);
  assert.equal(count("automated = 'woocommerce'"), 1);
});

test('reply threads, goes from the right mailbox, is filed in Sent and notifies nobody', async () => {
  const q = db.prepare("SELECT * FROM inbox_messages WHERE message_id = '<q1@client.fr>'").get();
  await inbox.send('mossbloom_fr', { to: 'zoe@client.fr', subject: 'Re: ' + q.subject, text: 'Merci', replyTo: q.id });
  assert.equal(outbox[0].envelope.from, 'info@mossbloom.fr');
  assert.match(outbox[0].raw.toString(), /In-Reply-To: <q1@client\.fr>/);
  assert.equal(folders.Sent.length, 1);
  assert.equal(count(`thread_id = ${q.thread_id}`), 2);
  assert.equal(count("direction = 'out'"), 1);
  assert.equal(sentToTelegram.length, 1);
});

test('read, star and archive are written to the server and survive a sync', async () => {
  const id = thread('Ancienne question');
  const get = () => db.prepare('SELECT * FROM inbox_messages WHERE thread_id = ?').all(id);
  await inbox.setFlag(get(), 'seen', true);
  await inbox.setFlag(get(), 'flagged', true);
  assert.ok(folders.INBOX[0].flags.has('\\Seen') && folders.INBOX[0].flags.has('\\Flagged'));
  await inbox.move(get(), 'archive');
  await sync();
  assert.equal(folders.Archive.length, 1);
  assert.deepEqual(get().map(m => [m.folder, m.seen, m.flagged]), [['archive', 1, 1]]);
  assert.equal(count(), 4, 'no duplicates after the move');
});

test('a change made in another mail app shows up; nothing is deleted locally', async () => {
  folders.INBOX.find(m => m.source.toString().includes('q1@client.fr')).flags.add('\\Seen');
  folders.INBOX.splice(0, folders.INBOX.length, ...folders.INBOX.filter(m => !m.source.toString().includes('wordpress@')));
  await sync();
  assert.equal(db.prepare("SELECT seen FROM inbox_messages WHERE message_id = '<q1@client.fr>'").get().seen, 1);
  assert.equal(count("folder = 'gone'"), 1);
  assert.equal(count(), 4);
});

test('attachments keep their names and are read on demand', async () => {
  await deliver('INBOX', { from: 'a@b.fr', subject: 'PJ', text: 'x', attachments: [{ filename: 'sąskaita-é.pdf', content: 'PDF' }] });
  await sync();
  const m = db.prepare("SELECT * FROM inbox_messages WHERE subject = 'PJ'").get();
  assert.equal(JSON.parse(m.attachments)[0].name, 'sąskaita-é.pdf');
  assert.equal((await inbox.fetchAttachments(m))[0].content.toString(), 'PDF');
});

test('a failed Telegram send is retried a limited number of times', async () => {
  const ok = telegram.call;
  let attempts = 0;
  telegram.call = async () => { attempts++; throw new Error('down'); };
  await deliver('INBOX', { from: 'r@b.fr', subject: 'Retry', text: 'x' });
  await sync();
  // skip the back-off between attempts
  for (let i = 0; i < 10; i++) {
    db.prepare('UPDATE notifications SET next_attempt_at = NULL').run();
    await notify.flush();
  }
  telegram.call = ok;
  assert.equal(attempts, 5);
});

test('a second incoming folder is imported quietly at first, then notifies', async () => {
  const before = sentToTelegram.length;
  await deliver('INBOX.Extra', { from: 'vieux@client.fr', subject: 'Deja la', text: 'x' });
  process.env.MOSSBLOOM_FR_MAIL_EXTRA_FOLDER = 'INBOX.Extra';
  await sync();
  assert.equal(count("folder = 'inbox2'"), 1);
  assert.equal(sentToTelegram.length, before, 'old mail stays quiet');
  await deliver('INBOX.Extra', { from: 'neuf@client.fr', subject: 'Nouveau', text: 'x' });
  await sync();
  assert.equal(sentToTelegram.length, before + 1);
  await inbox.move(db.prepare("SELECT * FROM inbox_messages WHERE subject = 'Nouveau'").all(), 'archive');
  assert.equal(folders['INBOX.Extra'].length, 1);
});

test('embedded pictures are not stored inside the message body', async () => {
  const picture = Buffer.alloc(100000, 7);
  await deliver('INBOX', {
    from: 'img@b.fr', subject: 'Photo', html: '<p>hi</p><img src="cid:p1"><img src="data:image/png;base64,' + picture.toString('base64') + '">',
    attachments: [{ filename: 'p.png', content: picture, cid: 'p1' }],
  });
  await sync();
  const m = db.prepare("SELECT * FROM inbox_messages WHERE subject = 'Photo'").get();
  assert.ok(m.body_html.length < 500, String(m.body_html.length));
  assert.equal(JSON.parse(m.attachments)[0].name, 'p.png');
});
