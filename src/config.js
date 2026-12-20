const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// تحميل ملف .env بدون أي مكتبة خارجية (لا يستبدل متغيرات الاستضافة الموجودة)
(function loadEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const missing = ['TOKEN', 'GUILD_ID'].filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`❌ ناقص في .env أو متغيرات الاستضافة: ${missing.join(', ')}`);
  process.exit(1);
}

const cfg = {
  root,
  token: process.env.TOKEN,
  guildId: process.env.GUILD_ID,
  owners: (process.env.OWNER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  botsDir: path.resolve(process.env.BOTS_DIR || path.join(root, 'bots')),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'data')),
  pythonBin: process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
  defaultStreamUrl: process.env.STREAM_URL || '',
  accent: 0x808080, // رمادي
};

fs.mkdirSync(cfg.botsDir, { recursive: true });
fs.mkdirSync(cfg.dataDir, { recursive: true });

module.exports = cfg;
