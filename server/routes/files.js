const express = require('express');
const router  = express.Router();
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const requireAuth = require('../middleware/auth');
const { allowed } = require('../services/permissions');
const db = require('../database');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../../data');
const uploadsDir = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const TYPES = {
  '.pdf':  ['application/pdf', b => b.slice(0, 5).toString() === '%PDF-'],
  '.jpg':  ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  '.jpeg': ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  '.png':  ['image/png', b => b.slice(0, 8).toString('hex') === '89504e470d0a1a0a'],
  '.webp': ['image/webp', b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP'],
};

function contentMatches(file) {
  const head = Buffer.alloc(12);
  const fd = fs.openSync(file.path, 'r');
  try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
  return TYPES[path.extname(file.filename)][1](head);
}

const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => {
    const ext  = path.extname(file.originalname).toLowerCase();
    const name = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, name);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!TYPES[path.extname(file.originalname).toLowerCase()]) return cb(new Error('Leidžiami tik PDF ir paveikslėliai'));
    cb(null, true);
  },
});

// expense attachments are only for those who may open accounting
const hidden = (req, file) => !!file.accounting_id && !allowed(req.user.role, 'GET', '/api/accounting');

// List files for an order, deal, or accounting entry
router.get('/', requireAuth, (req, res) => {
  const { store_id, order_id, deal_id, accounting_id, production_id } = req.query;
  let query = 'SELECT * FROM order_files WHERE 1=1';
  const params = [];
  if (store_id)     { query += ' AND store_id = ?';      params.push(store_id); }
  if (order_id)     { query += ' AND order_id = ?';      params.push(Number(order_id)); }
  if (deal_id)      { query += ' AND deal_id = ?';       params.push(Number(deal_id)); }
  if (accounting_id){ query += ' AND accounting_id = ?'; params.push(Number(accounting_id)); }
  if (production_id){ query += ' AND production_id = ?'; params.push(Number(production_id)); }
  query += ' ORDER BY uploaded_at DESC';
  res.json({ files: db.prepare(query).all(...params).filter(f => !hidden(req, f)) });
});

// Upload
router.post('/upload', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Failas nepasirinktas' });
  if (!contentMatches(req.file)) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: 'Failo turinys neatitinka jo tipo' });
  }
  const { store_id, order_id, deal_id, accounting_id, production_id } = req.body;

  const result = db.prepare(`
    INSERT INTO order_files (store_id, order_id, deal_id, accounting_id, production_id, filename, original_name, mime_type, file_size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    store_id       || null,
    order_id       ? Number(order_id)       : null,
    deal_id        ? Number(deal_id)        : null,
    accounting_id  ? Number(accounting_id)  : null,
    production_id  ? Number(production_id)  : null,
    req.file.filename,
    req.file.originalname,
    TYPES[path.extname(req.file.filename)][0],
    req.file.size
  );

  res.status(201).json({ file: db.prepare('SELECT * FROM order_files WHERE id = ?').get(result.lastInsertRowid) });
});

// Serve / view file inline
router.get('/:id', requireAuth, (req, res) => {
  const file = db.prepare('SELECT * FROM order_files WHERE id = ?').get(Number(req.params.id));
  if (!file || hidden(req, file)) return res.status(404).json({ error: 'Failas nerastas' });

  const filePath = path.join(uploadsDir, file.filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Failas nerastas diske' });

  // the type is taken from the stored extension, never from what the uploader claimed
  const type = TYPES[path.extname(file.filename).toLowerCase()]?.[0];
  const isViewable = !!type;
  res.setHeader('Content-Disposition',
    `${isViewable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
  res.setHeader('Content-Type', type || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(filePath);
});

// Delete
router.delete('/:id', requireAuth, (req, res) => {
  const file = db.prepare('SELECT * FROM order_files WHERE id = ?').get(Number(req.params.id));
  if (!file) return res.status(404).json({ error: 'Failas nerastas' });

  const filePath = path.join(uploadsDir, file.filename);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  db.prepare('DELETE FROM order_files WHERE id = ?').run(Number(req.params.id));
  res.json({ success: true });
});

// Multer error handler
router.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Failas per didelis (maks. 15 MB)' });
  res.status(400).json({ error: err.message });
});

module.exports = router;
