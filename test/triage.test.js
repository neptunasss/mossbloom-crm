'use strict';

// Invented messages modelled on the kinds of mail the store mailboxes receive.
const test = require('node:test');
const assert = require('node:assert');
const { db } = require('./helpers');
const triage = require('../server/services/inbox-triage');

const msg = (from, subject, body, extra = {}) => ({ direction: 'in', from_email: from, subject, body_text: body, automated: '', ...extra });
const sort = m => triage.categorize([].concat(m))[0];

test('real inquiries in every store language stay visible', () => {
  const inquiries = [
    msg('rita@gmail.com', 'Užklausa', 'Laba diena, kiek kainuotų samanų paveikslas 100x60 cm?'),
    msg('kirsten@softwarefirm.dk', 'Mosvæg til reception', 'Vi overvejer en mosvæg, ca H 2,45 m x B 3,0 m. Kan I give et tilbud?'),
    msg('jonas@hotmail.de', 'Frage', 'Hallo, was kostet ein Moosbild? Liebe Grüße'),
    msg('sanne@outlook.com', 'Vraag', 'Hallo, maken jullie ook moswanden? Ik wil graag een offerte.'),
    msg('paul@orange.fr', 'Bonjour', 'Pouvez-vous me faire un devis pour un tableau végétal ?'),
    msg('liga@inbox.lv', 'Jautājums', 'Labdien, cik maksā sūnu glezna? Gribu saņemt piedāvājumu.'),
    msg('erik@foretag.se', 'Förfrågan', 'Hej, vi vill ha en offert på en mossvägg.'),
    msg('amy@gmail.com', 'Question', 'Hi, I came across your shop. How much is the round moss wall art?'),
    msg('someone@gmail.com', 'Hello', 'Can you help me with something?'),
  ];
  for (const m of inquiries) assert.ok(['customer', 'b2b', 'custom'].includes(sort(m)), `${m.subject}: ${sort(m)}`);
});

test('solicitations, phishing and platform noise are set apart', () => {
  assert.equal(sort(msg('d@agency.example', 'Mossbloom bei ChatGPT', 'Kurz gefragt. Abmelden https://x')), 'spam');
  assert.equal(sort(msg('dev@gmail.com', 'Fresh ideas', 'We offer website redesign and SEO services.')), 'spam');
  assert.equal(sort(msg('ann@mail-host.example', 'Hinweis', 'Diese Prüfung ist gesetzlich erforderlich. Bitte Ihre persönlichen Daten bestätigen.')), 'spam');
  assert.equal(sort(msg('noreply@billing.example', 'Tilbagebetaling', 'Du har penge til udbetaling, log ind.', { automated: 'auto' })), 'spam');
  assert.equal(sort(msg('newsletter@service.tiktok.com', 'Someone you may know', 'Add friends')), 'auto');
  assert.equal(sort(msg('info@membership.example', 'Nyhedsbrev', 'Nye regler. Afmeld nyhedsbrevet her.')), 'auto');
});

test('website forms, orders, suppliers and warmup mail are recognised', () => {
  assert.equal(sort(msg('info@mossbloom.de', 'Anfrage nach Maß über Mossbloom.de', 'Name: A', { reply_to: 'kunde@gmail.com' })), 'custom');
  assert.equal(sort(msg('info@mossbloom.de', 'Unvollständiger Einkauf', 'Hallo!')), 'auto');
  assert.equal(sort(msg('let@framemaker.example', 'SV: PURCHASE ORDER 225', 'Ordre er modtaget')), 'supplier');
  db.prepare("INSERT INTO outreach_domains (domain) VALUES ('own-outreach.example')").run();
  assert.equal(sort(msg('info@own-outreach.example', 'Dėl pokalbio', 'Labas, koks laikas patogiausias?')), 'warmup');
});

test('a conversation we answered is never treated as spam', () => {
  const thread = [
    msg('ona@imone.example', 'Partnership', 'We would like to discuss collaboration, and our website is here. Unsubscribe'),
    { direction: 'out', from_email: 'info@mossbloom.dk', subject: 'Re: Partnership', body_text: 'Hi' },
  ];
  assert.ok(!['spam', 'auto'].includes(sort(thread)));
});

test('blocking and allowing a sender overrides the rules', () => {
  const pitch = msg('seo@vendor.example', 'Offer', 'SEO services for your shop');
  triage.setRule('allow', 'seo@vendor.example');
  assert.notEqual(sort(pitch), 'spam');
  triage.setRule('block', 'seo@vendor.example');
  assert.equal(sort(pitch), 'spam');
  assert.throws(() => triage.setRule('block', 'gmail.com'), /viešas/);
  assert.throws(() => triage.setRule('block', 'info@mossbloom.dk'), /Savo/);
});
