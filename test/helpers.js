'use strict';
// Every test file gets its own empty database in a temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-test-'));
for (const k of Object.keys(process.env)) if (/^(TELEGRAM_|GOOGLE_|.*_MAIL_)/.test(k)) delete process.env[k];
module.exports = { db: require('../server/database') };
