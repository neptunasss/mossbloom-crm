'use strict';

// Customer-service mailboxes (info@ per store). Separate from cold outreach,
// which has its own mailboxes, tables and worker.
const STORES = require('../../public/js/stores');

/** Hostinger defaults; every value can be overridden per store from the environment. */
function mailbox(storeId) {
  const store = STORES.find(s => s.id === storeId);
  if (!store) return null;
  const env = key => process.env[`${store.env}_MAIL_${key}`];
  const user = env('USER') || store.mailbox;
  const imapPort = Number(env('IMAP_PORT') || 993);
  const smtpPort = Number(env('SMTP_PORT') || 465);
  return {
    store,
    address: store.mailbox,
    configured: !!env('PASSWORD'),
    // a second folder that receives incoming mail; a server-side filter files bloom.lt mail there
    extraInbox: env('EXTRA_FOLDER') || (storeId === 'bloom_lt' ? 'INBOX.Notifications' : ''),
    passwordVar: `${store.env}_MAIL_PASSWORD`,
    imap: {
      host: env('IMAP_HOST') || 'imap.hostinger.com', port: imapPort, secure: imapPort === 993,
      auth: { user, pass: env('PASSWORD') },
    },
    smtp: {
      host: env('SMTP_HOST') || 'smtp.hostinger.com', port: smtpPort, secure: smtpPort === 465,
      auth: { user, pass: env('PASSWORD') },
    },
  };
}

const all = () => STORES.map(s => mailbox(s.id));

const SIGNATURES = {
  bloom_lt:     'Pagarbiai,\nBloom komanda\ninfo@bloom.lt · bloom.lt',
  mossbloom_dk: 'Med venlig hilsen\nMossbloom\ninfo@mossbloom.dk · mossbloom.dk',
  mossbloom_de: 'Mit freundlichen Grüßen\nMossbloom\ninfo@mossbloom.de · mossbloom.de',
  mossbloom_nl: 'Met vriendelijke groet,\nMossbloom\ninfo@mossbloom.nl · mossbloom.nl',
  mossbloom_fr: 'Cordialement,\nL’équipe Mossbloom\ninfo@mossbloom.fr · mossbloom.fr',
  mossbloom_lv: 'Ar cieņu,\nMossbloom\ninfo@mossbloom.lv · mossbloom.lv',
  mossbloom_se: 'Med vänlig hälsning\nMossbloom\ninfo@mossbloom.se · mossbloom.se',
};

module.exports = { mailbox, all, SIGNATURES };
