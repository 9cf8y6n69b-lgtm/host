const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const AdmZip = require('adm-zip');
const { db, decrypt } = require('./db');

const run = promisify(execFile);
const procs = new Map(); // subId -> { child, restarts, stopped }

const api = (p, token, opts = {}) =>
  fetch(`https://discord.com/api/v10${p}`, {
    ...opts,
    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });

// يجهز ملفات البوت للعميل داخل data/bots/<id> ويكتب التوكن وايدي السيرفر
async function deploy(sub, service, token) {
  const dir = path.join('data', 'bots', String(sub.id));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const src = service.file_path;
  if (!src || !fs.existsSync(src)) throw new Error('ملف البوت غير موجود لهذي الخدمة');
  if (src.endsWith('.zip')) {
    new AdmZip(src).extractAllTo(dir, true);
  } else {
    fs.copyFileSync(src, path.join(dir, 'index.js'));
  }
  // لو الملف داخل مجلد واحد، نستخدم المجلد
  let root = dir;
  const items = fs.readdirSync(dir);
  if (items.length === 1 && fs.statSync(path.join(dir, items[0])).isDirectory()) root = path.join(dir, items[0]);

  fs.writeFileSync(path.join(root, '.env'), `TOKEN=${token}\nDISCORD_TOKEN=${token}\nBOT_TOKEN=${token}\nGUILD_ID=${sub.guild_id}\n`);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token, guildId: sub.guild_id }, null, 2));
  if (fs.existsSync(path.join(root, 'package.json'))) {
    await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: root, timeout: 240000,
    });
  }
  db.prepare('UPDATE subscriptions SET dir=? WHERE id=?').run(root, sub.id);
  return root;
}

function entryOf(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.main) return pkg.main;
  } catch {}
  return 'index.js';
}

function start(subId) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(subId);
  if (!sub || !sub.dir || procs.get(subId)?.child) return false;
  const token = decrypt(sub.token_enc);
  const out = fs.openSync(path.join(sub.dir, 'out.log'), 'a');
  const state = procs.get(subId) || { restarts: 0 };
  state.stopped = false;
  const child = spawn(process.execPath, [entryOf(sub.dir)], {
    cwd: sub.dir,
    // نعطي البوت فقط المتغيرات اللي يحتاجها، بدون توكن بوت المتجر
    env: { PATH: process.env.PATH, NODE_ENV: 'production', TOKEN: token, DISCORD_TOKEN: token, BOT_TOKEN: token, GUILD_ID: sub.guild_id },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // نكتب مخرجات بوت العميل في out.log وفي لوقز Render بعد
  const tag = `[sub ${subId}] `;
  const pipeOut = (stream, target) => stream.on('data', (d) => {
    fs.writeSync(out, d);
    target.write(d.toString().split('\n').filter(Boolean).map((l) => tag + l).join('\n') + '\n');
  });
  pipeOut(child.stdout, process.stdout);
  pipeOut(child.stderr, process.stderr);
  child.on('error', (e) => console.error(tag + 'spawn error:', e.message));
  child.on('exit', (code, sig) => console.log(tag + `exited code=${code} signal=${sig}`));
  state.child = child;
  procs.set(subId, state);
  child.on('exit', () => {
    state.child = null;
    const cur = db.prepare('SELECT status FROM subscriptions WHERE id=?').get(subId);
    if (!state.stopped && cur?.status === 'active' && state.restarts < 5) {
      state.restarts++;
      setTimeout(() => start(subId), 5000 * state.restarts);
    }
  });
  setTimeout(() => { if (state.child) state.restarts = 0; }, 60000);
  return true;
}

function stop(subId) {
  const s = procs.get(subId);
  if (!s) return;
  s.stopped = true;
  s.child?.kill('SIGTERM');
  s.child = null;
}

const isRunning = (subId) => !!procs.get(subId)?.child;

function remove(sub) {
  stop(sub.id);
  if (sub.dir) fs.rmSync(path.join('data', 'bots', String(sub.id)), { recursive: true, force: true });
}

function startAll() {
  for (const s of db.prepare("SELECT id FROM subscriptions WHERE status='active'").all()) start(s.id);
}

module.exports = { api, deploy, start, stop, isRunning, remove, startAll };
