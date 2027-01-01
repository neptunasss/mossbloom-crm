require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const path = require('path');

require('./database');

const telegram = require('./services/telegram');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');

const security = require('./middleware/security');
// Railway terminates TLS in front of the app
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(security.guard);

// 10mb: outreach CSV lead import posts parsed rows as JSON (default 100kb → HTTP 413)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

app.use(session({
  store: new SQLiteStore({ dir: DATA_DIR, db: 'sessions.db' }),
  secret: security.sessionSecret(DATA_DIR),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000,
  },
}));

const ordersModule = require('./routes/orders');

app.use('/api/auth',       require('./routes/auth'));
app.use('/api/users',      require('./routes/users'));
app.use('/api/orders',     ordersModule.router);
app.use('/api/customers',  require('./routes/customers'));
app.use('/api/stores',     require('./routes/stores'));
app.use('/api/deals',      require('./routes/deals'));
app.use('/api/files',      require('./routes/files'));
app.use('/api/accounting', require('./routes/accounting'));
app.use('/api/bookkeeping', require('./routes/bookkeeping'));
app.use('/api/dashboard',  require('./routes/dashboard'));
app.use('/api/production', require('./routes/production').router);
app.use('/api/catalog',    require('./routes/catalog'));
app.use('/api/quotes',     require('./routes/quotes'));
app.use('/api/products',  require('./routes/products'));
app.use('/api/invoices',  require('./routes/invoices'));
app.use('/api/clients',   require('./routes/clients'));
app.use('/api/todos',     require('./routes/todos'));
app.use('/api/admin',     require('./routes/admin'));
app.use('/api/system',    require('./routes/system'));
app.use('/api/inbox',     require('./routes/inbox'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/outreach/warmup', require('./routes/outreach-warmup'));
app.use('/api/outreach',  require('./routes/outreach'));

// Public (no auth) — unsubscribe links from outreach emails
app.use('/u', require('./routes/unsubscribe'));

app.use(express.static(path.join(__dirname, '../public')));

// Outreach worker: separate process in the same service (it needs the same
// SQLite volume). Auto-restarts 30s after a crash.
function startOutreachWorker() {
  if (process.env.OUTREACH_WORKER_DISABLED === 'true') {
    console.log('[WORKER] disabled via OUTREACH_WORKER_DISABLED=true');
    return;
  }
  const { fork } = require('child_process');
  const readline = require('readline');
  let child = null;
  let stopping = false;

  const spawn = () => {
    child = fork(path.join(__dirname, 'worker/index.js'), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    readline.createInterface({ input: child.stdout }).on('line', l => console.log(`[WORKER] ${l}`));
    readline.createInterface({ input: child.stderr }).on('line', l => console.error(`[WORKER] ${l}`));
    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) return;
      console.error(`[WORKER] exited (code ${code}, signal ${signal}) — restarting in 30s`);
      setTimeout(spawn, 30000);
    });
  };

  const shutdown = () => {
    stopping = true;
    if (!child) process.exit(0);
    child.once('exit', () => process.exit(0));
    child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 25000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  spawn();
}

// sorts mail that arrived before the rules existed or changed; sends nothing
const sorted = require('./services/inbox-triage').reclassifyIfOutdated();
if (sorted) console.log(`[inbox] sorted ${sorted} conversations`);

app.listen(PORT, () => {
  console.log(`\nMossbloom CRM → http://localhost:${PORT}`);

  // ENV CHECK — printed on every startup so Railway logs show config state
  console.log('\n── ENV CHECK ──────────────────────────────────');
  const envCheck = [
    ...require('../public/js/stores').flatMap(s => ['URL', 'KEY', 'SECRET'].map(k => [`${s.env}_${k}`, process.env[`${s.env}_${k}`]])),
    ['SESSION_SECRET',      process.env.SESSION_SECRET],
    ['ADMIN_PASSWORD',      process.env.ADMIN_PASSWORD],
    ['TELEGRAM_BOT_TOKEN',  process.env.TELEGRAM_BOT_TOKEN],
    ['GOOGLE_SHEET_ID',     process.env.GOOGLE_SHEET_ID],
    ['GOOGLE_SERVICE_ACCOUNT_EMAIL', process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL],
    ['GOOGLE_SERVICE_ACCOUNT_KEY', process.env.GOOGLE_SERVICE_ACCOUNT_KEY ? `SET (${process.env.GOOGLE_SERVICE_ACCOUNT_KEY.length} chars)` : 'MISSING ⚠️'],
    ['ENCRYPTION_KEY',      process.env.ENCRYPTION_KEY],
    ['PUBLIC_URL',          process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN && `(from RAILWAY_PUBLIC_DOMAIN) https://${process.env.RAILWAY_PUBLIC_DOMAIN}`)],
  ];
  for (const [name, val] of envCheck) {
    const display = name.endsWith('_SECRET') || name.endsWith('_KEY') || name.endsWith('_TOKEN') || name === 'SESSION_SECRET' || name === 'ADMIN_PASSWORD'
      ? (val ? `SET (${val.length} chars)` : 'MISSING ⚠️')
      : (val || 'MISSING ⚠️');
    console.log(`  ${name.padEnd(22)} = ${display}`);
  }
  console.log('───────────────────────────────────────────────\n');
  startOutreachWorker();
  if (telegram.configured) {
    require('./services/notifications').recover();
    telegram.startPolling();
  } else {
    console.log('Telegram: not configured (set TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID in .env to enable)');
  }
  console.log('');

  const jobs       = require('./services/jobs');
  const sheetsSync = require('./services/sheets-sync');
  const catalog = require('./services/catalog');
  const { importClientsFromOrders } = require('./services/clients-import');

  jobs.schedule('woocommerce-orders', async () => {
    const results = await ordersModule.runSync();
    importClientsFromOrders();
    return results.map(r => ({ store: r.store, status: r.status, count: r.count }));
  }, 15 * 60 * 1000, 3000, { retries: 0 });

  if (sheetsSync.isConfigured()) {
    jobs.schedule('sheets-sync', () => sheetsSync.runSync(), 15 * 60 * 1000, 8000);
  } else {
    console.log('Google Sheets: not configured — B2B orders and expenses will not sync');
  }

  // Store mailboxes: every minute, each on its own so one failure never delays the others
  if (process.env.INBOX_DISABLED !== 'true') {
    const inbox = require('./services/inbox');
    const mailNotify = require('./services/mail-notify');
    for (const box of require('./services/mail-config').all()) {
      if (!box.configured) continue;
      const tick = () => inbox.syncMailbox(box.store.id)
        .then(() => mailNotify.flush())
        .catch(err => console.error(`[inbox] ${box.address}: ${err.message}`));
      setTimeout(tick, 5000);
      setInterval(tick, 60 * 1000);
    }
  }

  // the start-up copy alone would age for as long as the process runs
  jobs.schedule('database-backup', async () => require('./database').dailyBackup(), 6 * 60 * 60 * 1000, 120000, { retries: 0 });

  jobs.schedule('exchange-rates', () => require('./services/fx').syncHistory(), 24 * 60 * 60 * 1000, 15000, { retries: 1 });

  // with Telegram on, the notification job checks the websites itself
  if (!telegram.configured) jobs.schedule('website-check', () => require('./services/monitor').checkSites(), 5 * 60 * 1000, 30000, { retries: 0 });

  if (telegram.configured) {
    const watch = require('./services/notify-watch');
    jobs.schedule('notifications', async () => ({ sent: await watch.run() }), 5 * 60 * 1000, 90000, { retries: 0 });
  }

  const reminders = require('./services/task-reminders');
  jobs.schedule('task-reminders', async () => ({ sent: await reminders.sendDue() }), 30 * 60 * 1000, 60000, { retries: 0 });

  catalog.seedCosts();
  jobs.schedule('catalog-sync', () => catalog.sync(), 24 * 60 * 60 * 1000, 20000, { retries: 0 });
});
