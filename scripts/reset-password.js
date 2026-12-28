'use strict';

// Recovery when the owner cannot sign in. Run on the server:
//   node scripts/reset-password.js <username>
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../server/database');

const username = process.argv[2];
const user = username && db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (!user) {
  console.error('Usage: node scripts/reset-password.js <existing username>');
  process.exit(1);
}
const password = crypto.randomBytes(12).toString('base64url');
db.prepare("UPDATE users SET password_hash = ?, role = 'owner', active = 1, session_version = session_version + 1 WHERE id = ?")
  .run(bcrypt.hashSync(password, 12), user.id);
console.log(`Temporary password for ${username}: ${password}`);
process.exit(0);
