const fs = require('fs');
const path = require('path');
const FILE = 'data/emojis.json';
let map = {};
const reload = () => { try { map = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { map = {}; } };
reload();

const fallback = {
  ticket: '🎫', cart: '🛒', check: '✅', check_circle: '✅', x_circle: '❌', clock: '🕐', discount: '🏷️',
  gift: '🎁', tools: '🛠️', bot: '🤖', settings: '⚙️', key: '🔑', refresh: '🔄', renew: '🔁', trash: '🗑️',
  user_search: '🔎', bell: '🔔', price: '💲', card: '💳', receipt: '🧾', shield_check: '🛡️', server: '🖥️',
  store: '🏪', pin: '📌', plus: '➕', link: '🔗', star: '⭐', crown: '👑', warning: '⚠️', info: 'ℹ️',
  support: '🎧', pointer: '👆', dollar_hand: '💰', tag: '🏷️', package: '📦', verified: '✅', sparkle: '✨',
  calendar: '📅', order_new: '🛒', tech_issue: '🛠️', inquiry: '❓', images: '🖼️', pause: '⏸️', speed: '⚡',
  user_settings: '👤', undo: '↩️', rating: '⭐',
};
const E = (name) => map[name] || fallback[name] || '▫️';
E.reload = reload;

// الإيموجيات اللي يستخدمها البوت ترفع أول
const USED = Object.keys(fallback);

// يرفع كل الإيموجيات للسيرفر، ولو امتلأ يكمل في إيموجيات التطبيق
E.install = async (client, guild) => {
  const files = fs.readdirSync('emojis').filter((f) => f.endsWith('.png'))
    .sort((a, b) => (USED.includes(path.basename(b, '.png')) ? 1 : 0) - (USED.includes(path.basename(a, '.png')) ? 1 : 0));
  const eg = await guild.emojis.fetch();
  const ea = await client.application.emojis.fetch().catch(() => new Map());
  const next = { ...map };
  const r = { guild: 0, app: 0, skipped: 0, failed: 0, total: files.length };
  let guildFull = false;
  for (const f of files) {
    const base = path.basename(f, '.png');
    const name = `nv_${base}`;
    const found = [...eg.values()].find((e) => e.name === name) || [...ea.values()].find((e) => e.name === name);
    if (found) { next[base] = found.toString(); r.skipped++; continue; }
    const file = path.join('emojis', f);
    if (!guildFull) {
      try { next[base] = (await guild.emojis.create({ attachment: file, name })).toString(); r.guild++; continue; }
      catch (err) { if (err.code === 30008) guildFull = true; else { r.failed++; continue; } }
    }
    try { next[base] = (await client.application.emojis.create({ attachment: file, name })).toString(); r.app++; }
    catch { r.failed++; }
  }
  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  reload();
  return r;
};
E.summary = (r) => `تم رفع الإيموجيات (${r.total}):\n• للسيرفر: ${r.guild}\n• للتطبيق (لما امتلأ السيرفر): ${r.app}\n• موجودة من قبل: ${r.skipped}\n• فشلت: ${r.failed}`;

module.exports = E;
