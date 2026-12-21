const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const project = require('./project');

const RUNNERS = { '.js': 'node', '.mjs': 'node', '.cjs': 'node', '.py': 'python' };
const STATE_FILE = path.join(cfg.dataDir, 'state.json');
const MAX_LOG_LINES = 200;

let state = { bots: {} };
const running = new Map(); // file -> { proc, startedAt, stopped }
const restarts = new Map(); // file -> عدد محاولات إعادة التشغيل التلقائية
const timers = new Map(); // file -> مؤقت إعادة التشغيل
const MAX_RESTARTS = 5;
const RESTART_BASE_MS = Number(process.env.RESTART_DELAY_MS) || 5000;
let shuttingDown = false;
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

/** توكن البوت: المحفوظ من اللوحة، وإلا متغير بيئة TOKEN_<الاسم> (مثال: TOKEN_NORV_BOT) */
const envKey = (file) => 'TOKEN_' + file.toUpperCase().replace(/[^A-Z0-9]/g, '_');
function tokenFor(file) {
  return (state.bots[file]?.token || process.env[envKey(file)] || '').trim();
}

function entry(file) {
  return (state.bots[file] ||= { token: '', presence: null, autostart: false });
}

// ───────────── الملفات ─────────────
const IGNORED_DIRS = new Set(['node_modules', '__pycache__']);

/** ملفات .js/.py مباشرة + مجلدات مشاريع (من zip) فيها ملف رئيسي معروف */
function listFiles() {
  try {
    return fs
      .readdirSync(cfg.botsDir, { withFileTypes: true })
      .filter((d) => {
        if (d.isFile()) return !!RUNNERS[path.extname(d.name).toLowerCase()];
        if (d.isDirectory()) {
          if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) return false;
          return !!project.detectEntry(path.join(cfg.botsDir, d.name));
        }
        return false;
      })
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** يحدد كيف يُشغَّل هذا الاسم: { cwd, entry, kind: 'node'|'python', isDir } */
function resolveBot(file) {
  const full = path.join(cfg.botsDir, file);
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    throw new Error('الملف غير موجود في مجلد bots.');
  }
  if (st.isDirectory()) {
    const d = project.detectEntry(full);
    if (!d) throw new Error('لم أجد الملف الرئيسي للمشروع (index.js / main.py ...).');
    return { cwd: full, entry: d.file, kind: d.kind, isDir: true };
  }
  const kind = RUNNERS[path.extname(file).toLowerCase()] === 'node' ? 'node' : 'python';
  return { cwd: cfg.botsDir, entry: file, kind, isDir: false };
}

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

// ───────────── كتابة التوكن داخل ملفات البوت (.env / config.json) ─────────────
const CRED_KEYS = ['TOKEN', 'DISCORD_TOKEN', 'BOT_TOKEN', 'GUILD_ID'];

function writeCreds(cwd, token) {
  if (!token) return;
  try {
    const envFile = path.join(cwd, '.env');
    const keep = fs.existsSync(envFile)
      ? fs
          .readFileSync(envFile, 'utf8')
          .split(/\r?\n/)
          .filter((l) => l.trim() && !CRED_KEYS.some((k) => new RegExp(`^\\s*${k}\\s*=`).test(l)))
      : [];
    const vals = { TOKEN: token, DISCORD_TOKEN: token, BOT_TOKEN: token, GUILD_ID: cfg.guildId };
    fs.writeFileSync(envFile, [...keep, ...CRED_KEYS.map((k) => `${k}=${vals[k]}`)].join('\n') + '\n', { mode: 0o600 });

    const jsonFile = path.join(cwd, 'config.json');
    let obj = {};
    if (fs.existsSync(jsonFile)) {
      try {
        obj = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      } catch {
        obj = null;
      }
    }
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      obj.token = token;
      obj.guildId = cfg.guildId;
      fs.writeFileSync(jsonFile, JSON.stringify(obj, null, 2), { mode: 0o600 });
    }
  } catch {}
}

// ───────────── التشغيل والإيقاف ─────────────
function start(file, auto = false) {
  assertFile(file);
  if (!auto) restarts.set(file, 0);
  if (running.has(file)) throw new Error('هذا البوت يعمل بالفعل.');
  clearTimeout(timers.get(file));
  timers.delete(file);

  const e = entry(file);
  const token = tokenFor(file);
  const bot = resolveBot(file);
  const helpers = path.join(cfg.root, 'helpers');
  if (bot.isDir) writeCreds(bot.cwd, token);

  let cmd;
  let args;
  if (bot.kind === 'node') {
    cmd = process.execPath;
    // الملف التمهيدي يربط أي بوت discord.js بلوحة الحالة تلقائياً (بدون تعديل كود البوت)
    args = ['-r', path.join(helpers, 'auto-managed.js'), bot.entry];
  } else {
    cmd = (bot.isDir && project.venvPython(bot.cwd)) || cfg.pythonBin;
    args = ['-u', bot.entry];
  }

  // لا نمرر توكن بوت الإدارة للبوتات المستضافة، كل بوت يأخذ توكنه الخاص
  const env = project.cleanEnv();
  Object.assign(env, {
    PYTHONPATH: [helpers, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
    BOT_TOKEN: token,
    TOKEN: token,
    DISCORD_TOKEN: token,
    GUILD_ID: cfg.guildId,
    BOT_PRESENCE: JSON.stringify(e.presence || {}),
    PYTHONUNBUFFERED: '1',
  });

  const proc = spawn(cmd, args, {
    cwd: bot.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const rec = { proc, startedAt: Date.now() };
  running.set(file, rec);
  pushLog(file, `[manager] started pid=${proc.pid} (${bot.entry})`);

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
    if (rec.stopped || shuttingDown) return;

    // انهار البوت: نعيد التشغيل تلقائياً (حتى 5 مرات، وتُصفَّر العدادات إذا اشتغل أكثر من دقيقة)
    if (Date.now() - rec.startedAt > 60000) restarts.set(file, 0);
    const n = (restarts.get(file) || 0) + 1;
    if (n > MAX_RESTARTS) {
      pushLog(file, `[manager] توقفت إعادة التشغيل التلقائية بعد ${MAX_RESTARTS} محاولات. راجع الخطأ أعلاه.`);
      return;
    }
    restarts.set(file, n);
    const wait = RESTART_BASE_MS * n;
    pushLog(file, `[manager] إعادة تشغيل تلقائية بعد ${wait / 1000}ث (${n}/${MAX_RESTARTS})`);
    timers.set(
      file,
      setTimeout(() => {
        timers.delete(file);
        try {
          start(file, true);
        } catch (err) {
          pushLog(file, `[manager] تعذرت إعادة التشغيل: ${err.message}`);
        }
      }, wait),
    );
  });

  e.autostart = true;
  saveState();

  return {
    warning: token
      ? null
      : '⚠️ لم تضبط توكن لهذا البوت. اضغط زر **التوكن** وأدخله (أو ضعه داخل ملف البوت نفسه).',
  };
}

function stop(file, keepAutostart = false) {
  const pending = timers.has(file);
  clearTimeout(timers.get(file));
  timers.delete(file);
  restarts.set(file, 0);
  const rec = running.get(file);
  if (!rec) {
    if (pending) {
      if (!keepAutostart) {
        entry(file).autostart = false;
        saveState();
      }
      return Promise.resolve(); // كان بانتظار إعادة تشغيل تلقائية، ألغيناها
    }
    return Promise.reject(new Error('هذا البوت متوقف أصلاً.'));
  }
  rec.stopped = true;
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

/** يثبّت المكتبات إن كانت ناقصة (مشاريع مرفوعة مع الكود على GitHub مثلاً) */
async function ensureDeps(file) {
  const bot = resolveBot(file);
  if (bot.isDir && project.needsInstall(bot.cwd)) await setup(file);
}

async function restart(file) {
  if (running.has(file)) await stop(file);
  await ensureDeps(file);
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

// ───────────── تجهيز المشروع (تثبيت المكتبات) ─────────────
async function setup(file) {
  assertFile(file);
  const bot = resolveBot(file);
  if (!bot.isDir) return [];
  pushLog(file, '[manager] تجهيز المشروع ...');
  const steps = await project.installDeps(bot.cwd, (t) => pushLog(file, t));
  for (const st of steps) pushLog(file, `[manager] ${st.label}: ${st.ok ? 'OK' : 'FAILED'} (${st.detail})`);
  return steps;
}

// ───────────── معلومات ─────────────
const isRunning = (file) => running.has(file);
const getLogs = (file) => logs.get(file) || [];

function info(file) {
  const e = state.bots[file] || {};
  const rec = running.get(file);
  let bot = null;
  try {
    bot = resolveBot(file);
  } catch {}
  return {
    running: !!rec,
    pid: rec ? rec.proc.pid : null,
    uptimeMs: rec ? Date.now() - rec.startedAt : 0,
    kind: bot?.kind === 'python' ? 'Python' : 'Node.js',
    isDir: !!bot?.isDir,
    entry: bot?.entry || file,
    hasToken: !!tokenFor(file),
    presence: e.presence || null,
  };
}

// ───────────── دورة حياة المدير ─────────────
async function init() {
  loadState();
  // AUTOSTART=bot1,bot2 يشغّل هذه البوتات عند كل إقلاع (مفيد لأن data/ تُمسح في الاستضافة المجانية)
  const forced = (process.env.AUTOSTART || '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const file of listFiles()) {
    if (!(state.bots[file]?.autostart || forced.includes(file))) continue;
    try {
      await ensureDeps(file);
      start(file);
      console.log(`▶️  تشغيل تلقائي: ${file}`);
    } catch (err) {
      console.error(`تعذر تشغيل ${file}: ${err.message}`);
    }
  }
}

async function shutdown() {
  shuttingDown = true;
  for (const t of timers.values()) clearTimeout(t);
  await Promise.all([...running.keys()].map((f) => stop(f, true).catch(() => {})));
}

module.exports = {
  init,
  shutdown,
  listFiles,
  start,
  stop,
  restart,
  ensureDeps,
  setup,
  setToken,
  setPresence,
  isRunning,
  getLogs,
  info,
};
