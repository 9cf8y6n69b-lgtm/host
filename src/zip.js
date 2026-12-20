// قارئ zip بسيط وآمن بدون أي مكتبة خارجية (يعتمد على zlib المدمجة في Node)
// - يمنع الخروج من مجلد الوجهة (zip-slip)
// - يتجاهل الروابط الرمزية و node_modules و .git وما شابه
// - حدود على عدد الملفات والحجم بعد فك الضغط (حماية من zip bomb)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SKIP_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '__pycache__',
  '__MACOSX',
  '.venv',
  'venv',
  '.DS_Store',
]);

const LIMITS = { maxFiles: 3000, maxTotal: 150 * 1024 * 1024 };

function readEntries(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('الملف ليس zip صالحاً.');

  const total = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOff === 0xffffffff) throw new Error('zip64 غير مدعوم (الملف كبير جداً).');

  const entries = [];
  let p = cdOff;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ملف zip تالف.');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const attr = buf.readUInt32LE(p + 38);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({ name, flags, method, csize, usize, mode: attr >>> 16, lho });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function cleanName(name) {
  const norm = name.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = norm.split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..' || s.includes(':'))) throw new Error(`مسار غير آمن داخل zip: ${name}`);
  return { parts, isDir: norm.endsWith('/') };
}

/** يفك الضغط داخل destDir. يرجع { files } */
function extractZip(buf, destDir) {
  const entries = readEntries(buf);
  const dest = path.resolve(destDir);

  const items = [];
  for (const e of entries) {
    const { parts, isDir } = cleanName(e.name);
    if (!parts.length) continue;
    items.push({ e, parts, isDir });
  }

  // إن كان كل شيء داخل مجلد واحد، نزيل هذا المجلد
  const real = items.filter((it) => it.parts[0] !== '__MACOSX');
  const first = real[0]?.parts[0];
  const strip =
    !!first && real.every((it) => it.parts[0] === first && (it.parts.length > 1 || it.isDir));

  let files = 0;
  let total = 0;
  for (const { e, parts: all, isDir } of items) {
    const parts = strip ? all.slice(1) : all;
    if (!parts.length || isDir) continue;
    if (parts.some((s) => SKIP_SEGMENTS.has(s))) continue;
    if (((e.mode & 0xf000) === 0xa000)) continue; // رابط رمزي
    if (e.flags & 1) throw new Error('ملف zip مشفّر بكلمة مرور غير مدعوم.');
    if (e.method !== 0 && e.method !== 8) throw new Error('طريقة ضغط غير مدعومة داخل zip.');

    if (++files > LIMITS.maxFiles) throw new Error(`عدد الملفات داخل zip كبير (الحد ${LIMITS.maxFiles}).`);
    total += e.usize;
    if (total > LIMITS.maxTotal) throw new Error('الحجم بعد فك الضغط كبير جداً.');

    const out = path.resolve(dest, ...parts);
    if (!out.startsWith(dest + path.sep)) throw new Error(`مسار غير آمن داخل zip: ${e.name}`);

    const h = e.lho;
    if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) throw new Error('ملف zip تالف.');
    const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
    const raw = buf.subarray(start, start + e.csize);
    if (raw.length !== e.csize) throw new Error('ملف zip تالف.');

    let data;
    try {
      data = e.method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(e.usize, 1) });
    } catch {
      throw new Error(`تعذر فك ضغط: ${e.name}`);
    }

    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
  return { files };
}

module.exports = { extractZip };
