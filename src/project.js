// أدوات مشاريع البوتات (مجلدات): اكتشاف الملف الرئيسي + تثبيت المكتبات
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const NODE_CANDIDATES = [
  'index.js', 'main.js', 'bot.js', 'app.js', 'start.js',
  'src/index.js', 'src/main.js', 'src/bot.js', 'src/app.js',
  'index.mjs', 'main.mjs', 'bot.mjs',
];
const PY_CANDIDATES = [
  'main.py', 'bot.py', 'app.py', 'index.py', 'run.py', 'start.py', '__main__.py',
  'src/main.py', 'src/bot.py', 'src/app.py',
];

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

function inside(dir, rel) {
  const full = path.resolve(dir, rel);
  return full.startsWith(path.resolve(dir) + path.sep) ? full : null;
}

function nodeEntry(dir) {
  const pj = path.join(dir, 'package.json');
  if (isFile(pj)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
      const cand = [];
      if (typeof pkg.main === 'string') cand.push(pkg.main);
      const m = /^node\s+(?:--?\S+\s+)*([^\s&|;]+\.[cm]?js)\b/.exec(pkg.scripts?.start || '');
      if (m) cand.push(m[1]);
      for (const c of cand) {
        const full = inside(dir, c);
        if (full && isFile(full) && /\.[cm]?js$/.test(c)) return path.relative(dir, full).replace(/\\/g, '/');
      }
    } catch {}
  }
  return NODE_CANDIDATES.find((c) => isFile(path.join(dir, c))) || null;
}

function pyEntry(dir) {
  return PY_CANDIDATES.find((c) => isFile(path.join(dir, c))) || null;
}

/** يرجع { file, kind: 'node' | 'python' } أو null */
function detectEntry(dir) {
  const hasPkg = isFile(path.join(dir, 'package.json'));
  const order = hasPkg ? ['node', 'python'] : ['python', 'node'];
  for (const kind of order) {
    const file = kind === 'node' ? nodeEntry(dir) : pyEntry(dir);
    if (file) return { file, kind };
  }
  // ملف واحد فقط في الجذر؟
  try {
    const top = fs.readdirSync(dir).filter((f) => isFile(path.join(dir, f)));
    const js = top.filter((f) => /\.[cm]?js$/.test(f));
    const py = top.filter((f) => f.endsWith('.py'));
    if (js.length === 1 && !py.length) return { file: js[0], kind: 'node' };
    if (py.length === 1 && !js.length) return { file: py[0], kind: 'python' };
  } catch {}
  return null;
}

function venvPython(dir) {
  const p =
    process.platform === 'win32'
      ? path.join(dir, '.venv', 'Scripts', 'python.exe')
      : path.join(dir, '.venv', 'bin', 'python');
  return fs.existsSync(p) ? p : null;
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.TOKEN; // لا نمرر توكن بوت الإدارة للمكتبات المثبتة
  delete env.OWNER_IDS;
  for (const k of Object.keys(env)) if (k.startsWith('TOKEN_')) delete env[k]; // توكنات البوتات الأخرى
  return env;
}

function run(cmd, args, { cwd, onLine, timeout = 300000 }) {
  return new Promise((resolve) => {
    let done = false;
    let proc;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      finish({ code: -1, error: 'انتهت المهلة' });
    }, timeout);
    try {
      proc = spawn(cmd, args, {
        cwd,
        env: cleanEnv(),
        windowsHide: true,
        shell: process.platform === 'win32' && /\.cmd$|^npm$/.test(cmd),
      });
    } catch (e) {
      return finish({ code: -1, error: e.message });
    }
    const feed = (d) => onLine && onLine(d.toString());
    proc.stdout.on('data', feed);
    proc.stderr.on('data', feed);
    proc.on('error', (e) => finish({ code: -1, error: e.message }));
    proc.on('close', (code) => finish({ code }));
  });
}

/** يثبّت مكتبات المشروع (npm / pip). يرجع قائمة خطوات { label, ok, detail } */
async function installDeps(dir, onLine = () => {}) {
  const steps = [];

  const pj = path.join(dir, 'package.json');
  if (isFile(pj)) {
    let deps = [];
    try {
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
      deps = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies });
    } catch {
      steps.push({ label: 'npm', ok: false, detail: 'package.json غير صالح' });
    }
    if (deps.length) {
      onLine('[setup] npm install ...');
      const r = await run(process.platform === 'win32' ? 'npm.cmd' : 'npm',
        ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dir, onLine });
      steps.push({
        label: 'npm install',
        ok: r.code === 0,
        detail: r.code === 0 ? `${deps.length} مكتبة` : r.error || `رمز الخروج ${r.code}`,
      });
    }
  }

  const req = path.join(dir, 'requirements.txt');
  if (isFile(req)) {
    if (!venvPython(dir)) {
      onLine('[setup] إنشاء بيئة بايثون (.venv) ...');
      const v = await run(cfg.pythonBin, ['-m', 'venv', '.venv'], { cwd: dir, onLine, timeout: 120000 });
      if (v.code !== 0) onLine('[setup] تعذر إنشاء .venv، سيتم التثبيت على بايثون الاستضافة مباشرة.');
    }
    const py = venvPython(dir) || cfg.pythonBin;
    onLine('[setup] pip install -r requirements.txt ...');
    const r = await run(py, ['-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check'],
      { cwd: dir, onLine, timeout: 600000 });
    steps.push({
      label: 'pip install',
      ok: r.code === 0,
      detail: r.code === 0 ? 'تم' : r.error || `رمز الخروج ${r.code}`,
    });
  }

  return steps;
}

/** هل المشروع يحتاج تثبيت مكتبات (node_modules / .venv ناقصة)؟ */
function needsInstall(dir) {
  try {
    const pj = path.join(dir, 'package.json');
    if (isFile(pj)) {
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'));
      const has = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).length > 0;
      if (has && !fs.existsSync(path.join(dir, 'node_modules'))) return true;
    }
  } catch {}
  return isFile(path.join(dir, 'requirements.txt')) && !venvPython(dir);
}

module.exports = { detectEntry, installDeps, venvPython, cleanEnv, needsInstall };
