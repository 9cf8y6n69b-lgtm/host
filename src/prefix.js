// أوامر بدون سلاش (بادئة + اختصارات). مثال: !تكت  !اشتراكات  !ايموجيات
const { PermissionFlagsBits } = require('discord.js');
const { db, getSetting, setSetting } = require('./db');
const { embed, isStaff, money } = require('./utils');
const E = require('./emojis');
const tickets = require('./tickets');
const subs = require('./subs');
const reviews = require('./reviews');
const admin = require('./admin');

const PREFIX = process.env.PREFIX || '!';
const C = {};
const def = (name, aliases, level, usage, fn) => (C[name] = { name, aliases, level, usage, fn });
const clean = (m) => m.delete().catch(() => {});
const num = (v) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

def('ticket', ['تكت', 't'], 'admin', '[#قناة]', async (m) => { await (m.mentions.channels.first() || m.channel).send(tickets.panelPayload()); clean(m); });
def('subpanel', ['اشتراكات', 'sp'], 'admin', '[#قناة]', async (m) => { await (m.mentions.channels.first() || m.channel).send(subs.panelPayload()); clean(m); });
def('rate', ['تقييم', 'r'], 'staff', '@عضو', async (m) => {
  const u = m.mentions.users.first();
  if (!u || u.bot) return m.reply('منشن العضو. مثال: `' + PREFIX + 'تقييم @عضو`');
  await reviews.prompt(m.channel, u.id, m.author.id); clean(m);
});
def('services', ['خدمات', 'sv'], 'admin', '', async (m) => {
  const l = db.prepare('SELECT s.*, c.name cat FROM services s LEFT JOIN categories c ON c.id=s.category_id WHERE s.active=1').all();
  m.reply({ embeds: [embed('الخدمات', l.map((s) => `**#${s.id}** ${s.cat || '-'} / ${s.name} • ${money(s.price)} • ${s.duration_days} يوم${s.file_path ? ' • مستضاف' : ''}`).join('\n') || 'لا يوجد')] });
});
def('categories', ['اقسام', 'cats'], 'admin', '', async (m) => {
  m.reply({ embeds: [embed('الأقسام', db.prepare('SELECT * FROM categories').all().map((c) => `**#${c.id}** ${c.name}`).join('\n') || 'لا يوجد')] });
});
def('coupons', ['كوبونات', 'cp'], 'admin', '', async (m) => {
  const l = db.prepare('SELECT * FROM coupons').all();
  m.reply({ embeds: [embed('الكوبونات', l.map((c) => `\`${c.code}\` ${c.percent}% • استخدام ${c.uses}/${c.max_uses || '∞'}`).join('\n') || 'لا يوجد')] });
});
def('addcat', ['اضافة_قسم', 'ac'], 'admin', 'اسم القسم', async (m, a) => {
  if (!a.length) return m.reply('اكتب اسم القسم.');
  m.reply(`تم إضافة القسم (رقم ${db.prepare('INSERT INTO categories(name) VALUES(?)').run(a.join(' ')).lastInsertRowid}).`);
});
def('delcat', ['حذف_قسم', 'dc'], 'admin', 'رقم القسم', async (m, a) => {
  db.prepare('UPDATE services SET active=0 WHERE category_id=?').run(a[0]);
  db.prepare('DELETE FROM categories WHERE id=?').run(a[0]);
  m.reply('تم حذف القسم وخدماته.');
});
def('addservice', ['اضافة_خدمة', 'as'], 'admin', 'رقم_القسم السعر الأيام الاسم | الوصف  (+ ملف البوت مرفق)', async (m, a) => {
  const [cat, price, days] = [a[0], num(a[1]), num(a[2])];
  const [name, desc] = a.slice(3).join(' ').split('|').map((x) => x.trim());
  if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(cat) || price === null || days === null || !name)
    return m.reply(`الصيغة: \`${PREFIX}اضافة_خدمة رقم_القسم السعر الأيام الاسم | الوصف\``);
  let fp = null;
  const att = m.attachments.first();
  if (att) { try { fp = await admin.saveFile(att); } catch (e) { return m.reply(e.message); } }
  const r = db.prepare('INSERT INTO services(category_id,name,description,price,duration_days,file_path) VALUES(?,?,?,?,?,?)').run(cat, name, desc || null, price, days, fp);
  m.reply(`تم إضافة الخدمة (رقم ${r.lastInsertRowid})${fp ? ' مع ملف البوت' : ''}.`);
});
def('editservice', ['تعديل_خدمة', 'es'], 'admin', 'رقم الحقل(name/price/days/desc/file) القيمة', async (m, a) => {
  const cols = { name: 'name', price: 'price', days: 'duration_days', desc: 'description', file: 'file_path' };
  const col = cols[a[0 + 1]];
  if (!db.prepare('SELECT 1 FROM services WHERE id=?').get(a[0]) || !col) return m.reply(`الصيغة: \`${PREFIX}تعديل_خدمة رقم name|price|days|desc|file القيمة\``);
  let v = a.slice(2).join(' ');
  if (col === 'file_path') { const att = m.attachments.first(); if (!att) return m.reply('أرفق الملف.'); try { v = await admin.saveFile(att); } catch (e) { return m.reply(e.message); } }
  if (['price', 'duration_days'].includes(col) && num(v) === null) return m.reply('القيمة لازم تكون رقم.');
  db.prepare(`UPDATE services SET ${col}=? WHERE id=?`).run(v, a[0]);
  m.reply('تم التعديل.');
});
def('delservice', ['حذف_خدمة', 'ds'], 'admin', 'رقم الخدمة', async (m, a) => { db.prepare('UPDATE services SET active=0 WHERE id=?').run(a[0]); m.reply('تم حذف الخدمة.'); });
def('addcoupon', ['اضافة_كوبون', 'acp'], 'admin', 'الكود النسبة [أقصى_استخدام] [صلاحية_بالأيام]', async (m, a) => {
  const pct = num(a[1]);
  if (!a[0] || pct === null || pct < 1 || pct > 100) return m.reply(`الصيغة: \`${PREFIX}اضافة_كوبون الكود النسبة [أقصى_استخدام] [أيام]\``);
  try { db.prepare('INSERT INTO coupons(code,percent,max_uses,expires_at) VALUES(?,?,?,?)').run(a[0].toUpperCase(), pct, num(a[2]) || 0, num(a[3]) ? Date.now() + num(a[3]) * 86400000 : null); }
  catch { return m.reply('الكود موجود من قبل.'); }
  m.reply('تم إضافة الكوبون.');
});
def('delcoupon', ['حذف_كوبون', 'dcp'], 'admin', 'الكود', async (m, a) => { db.prepare('DELETE FROM coupons WHERE code=?').run(String(a[0]).toUpperCase()); m.reply('تم حذف الكوبون.'); });

const CFG = { ticket_category: 'raw', staff_role: 'role', customer_role: 'role', log_channel: 'channel', reviews_channel: 'channel', payment_info: 'text', currency: 'text' };
def('config', ['اعدادات', 'cfg'], 'admin', 'المفتاح القيمة', async (m, a) => {
  const t = CFG[a[0]];
  if (!t) return m.reply(`المفاتيح: ${Object.keys(CFG).map((k) => `\`${k}\``).join('، ')}\nمثال: \`${PREFIX}اعدادات staff_role @رتبة\``);
  const v = t === 'role' ? m.mentions.roles.first()?.id || a[1] : t === 'channel' ? m.mentions.channels.first()?.id || a[1] : t === 'raw' ? a[1] : a.slice(1).join(' ');
  if (!v) return m.reply('حدد القيمة.');
  setSetting(a[0], v);
  m.reply(`تم حفظ ${a[0]}.`);
});
def('emojis', ['ايموجيات', 'em'], 'admin', '', async (m) => {
  const msg = await m.reply('جاري رفع الإيموجيات، ممكن ياخذ كم دقيقة...');
  msg.edit(E.summary(await E.install(m.client, m.guild)));
});
def('alias', ['اختصار'], 'admin', 'add اختصار أمر | del اختصار | list', async (m, a) => {
  const al = JSON.parse(getSetting('aliases') || '{}');
  if (a[0] === 'add' && a[1] && C[a[2]]) { al[a[1].toLowerCase()] = a[2]; setSetting('aliases', JSON.stringify(al)); return m.reply(`تم: \`${PREFIX}${a[1]}\` = ${a[2]}`); }
  if (a[0] === 'del' && al[a[1]]) { delete al[a[1]]; setSetting('aliases', JSON.stringify(al)); return m.reply('تم الحذف.'); }
  if (a[0] === 'list') return m.reply(Object.entries(al).map(([k, v]) => `\`${PREFIX}${k}\` = ${v}`).join('\n') || 'ما فيه اختصارات مخصصة.');
  m.reply(`الصيغة: \`${PREFIX}اختصار add اختصار اسم_الأمر\`\nأسماء الأوامر: ${Object.keys(C).join('، ')}`);
});
def('help', ['اوامر', 'h'], 'staff', '', async (m) => {
  const al = JSON.parse(getSetting('aliases') || '{}');
  const lines = Object.values(C).map((c) => {
    const extra = [...c.aliases, ...Object.entries(al).filter(([, v]) => v === c.name).map(([k]) => k)];
    return `\`${PREFIX}${c.name}\` (${extra.join('، ')}) ${c.usage}`;
  });
  m.reply({ embeds: [embed('الأوامر', lines.join('\n'))] });
});

function resolve(word) {
  const w = word.toLowerCase();
  if (C[w]) return C[w];
  const found = Object.values(C).find((c) => c.aliases.includes(w));
  if (found) return found;
  return C[JSON.parse(getSetting('aliases') || '{}')[w]];
}

async function handle(m) {
  if (m.author.bot || !m.guild || !m.content.startsWith(PREFIX)) return;
  const [word, ...args] = m.content.slice(PREFIX.length).trim().split(/\s+/);
  const cmd = word && resolve(word);
  if (!cmd) return;
  const ok = cmd.level === 'admin' ? m.member.permissions.has(PermissionFlagsBits.Administrator) : isStaff(m.member);
  if (!ok) return m.reply('ما عندك صلاحية.');
  try { await cmd.fn(m, args); } catch (err) { console.error(err); m.reply('صار خطأ، حاول مرة ثانية.').catch(() => {}); }
}

module.exports = { handle };
