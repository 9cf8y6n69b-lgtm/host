const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const RUNNERS = { '.js': 'node', '.mjs': 'node', '.cjs': 'node', '.py': 'python' };
const STATE_FILE = path.join(cfg.dataDir, 'state.json');
const MAX_LOG_LINES = 200;

let state = { bots: {} };
const running = new Map(); // file -> { proc, startedAt }
const logs = new Map(); // file -> string[]

// ───────────── الحالة المحفوظة (توكنات + حالات + تشغيل تلقائي) ─────────────
function loadState() {
  try {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    state = { bots: {} };
  }
  if (!state.bots) state.bots = {};
}

function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

function entry(file) {
  return (state.bots[file] ||= { token: '', presence: null, autostart: false });
}

// ───────────── الملفات ─────────────
function listFiles() {
  try {
    return fs
      .readdirSync(cfg.botsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && RUNNERS[path.extname(d.name).toLowerCase()])
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

const kindOf = (file) => RUNNERS[path.extname(file).toLowerCase()];

function assertFile(file) {
  if (!listFiles().includes(file)) throw new Error('الملف غير موجود في مجلد bots.');
}

function pushLog(file, text) {
  const arr = logs.get(file) || [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim()) arr.push(line);
  }
  while (arr.length > MAX_LOG_LINES) arr.shift();
  logs.set(file, arr);
}

// ───────────── التشغيل والإيقاف ─────────────
function start(file) {
  assertFile(file);
  if (running.has(file)) throw new Error('هذا البوت يعمل بالفعل.');

  const e = entry(file);
  const kind = kindOf(file);
  const cmd = kind === 'node' ? process.execPath : cfg.pythonBin;
  const args = kind === 'python' ? ['-u', file] : [file];

  // لا نمرر توكن بوت الإدارة للبوتات المستضافة، كل بوت يأخذ توكنه الخاص
  const env = { ...process.env };
  delete env.TOKEN;
  delete env.OWNER_IDS;
  Object.assign(env, {
    BOT_TOKEN: e.token || '',
    TOKEN: e.token || '',
    DISCORD_TOKEN: e.token || '',
    GUILD_ID: cfg.guildId,
    BOT_PRESENCE: JSON.stringify(e.presence || {}),
    PYTHONUNBUFFERED: '1',
  });

  const proc = spawn(cmd, args, {
    cwd: cfg.botsDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const rec = { proc, startedAt: Date.now() };
  running.set(file, rec);
  logs.set(file, []);
  pushLog(file, `[manager] started pid=${proc.pid}`);

  const onData = (d) => pushLog(file, d.toString());
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.stdin.on('error', () => {});
  proc.on('error', (err) => {
    pushLog(file, `[manager] spawn error: ${err.message}`);
    if (running.get(file) === rec) running.delete(file);
  });
  proc.on('exit', (code, sig) => {
    pushLog(file, `[manager] exited code=${code} signal=${sig}`);
    if (running.get(file) === rec) running.delete(file);
  });

  e.autostart = true;
  saveState();

  return {
    warning: e.token
      ? null
      : '⚠️ لم تضبط توكن لهذا البوت. اضغط زر **التوكن** وأدخله (أو ضعه داخل ملف البوت نفسه).',
  };
}

function stop(file, keepAutostart = false) {
  const rec = running.get(file);
  if (!rec) return Promise.reject(new Error('هذا البوت متوقف أصلاً.'));
  if (!keepAutostart) {
    entry(file).autostart = false;
    saveState();
  }
  return new Promise((resolve) => {
    const killer = setTimeout(() => {
      try {
        rec.proc.kill('SIGKILL');
      } catch {}
    }, 5000);
    rec.proc.once('exit', () => {
      clearTimeout(killer);
      resolve();
    });
    try {
      rec.proc.kill('SIGTERM');
    } catch {
      clearTimeout(killer);
      resolve();
    }
  });
}

async function restart(file) {
  if (running.has(file)) await stop(file);
  return start(file);
}

// ───────────── التوكن والحالة ─────────────
function setToken(file, token) {
  assertFile(file);
  entry(file).token = (token || '').trim();
  saveState();
}

/** يحفظ الحالة، ويطبقها فوراً إن كان البوت شغّالاً. يرجع true إذا طُبقت فوراً. */
function setPresence(file, presence) {
  assertFile(file);
  entry(file).presence = presence;
  saveState();
  const rec = running.get(file);
  if (!rec) return false;
  try {
    rec.proc.stdin.write(JSON.stringify({ type: 'presence', ...presence }) + '\n');
    return true;
  } catch {
    return false;
  }
}

// ───────────── معلومات ─────────────
const isRunning = (file) => running.has(file);
const getLogs = (file) => logs.get(file) || [];

function info(file) {
  const e = state.bots[file] || {};
  const rec = running.get(file);
  return {
    running: !!rec,
    pid: rec ? rec.proc.pid : null,
    uptimeMs: rec ? Date.now() - rec.startedAt : 0,
    kind: kindOf(file) === 'python' ? 'Python' : 'Node.js',
    hasToken: !!e.token,
    presence: e.presence || null,
  };
}

// ───────────── دورة حياة المدير ─────────────
function init() {
  loadState();
  for (const file of listFiles()) {
    if (state.bots[file]?.autostart) {
      try {
        start(file);
        console.log(`▶️  تشغيل تلقائي: ${file}`);
      } catch (err) {
        console.error(`تعذر تشغيل ${file}: ${err.message}`);
      }
    }
  }
}

async function shutdown() {
  await Promise.all([...running.keys()].map((f) => stop(f, true).catch(() => {})));
}

module.exports = {
  init,
  shutdown,
  listFiles,
  start,
  stop,
  restart,
  setToken,
  setPresence,
  isRunning,
  getLogs,
  info,
};
