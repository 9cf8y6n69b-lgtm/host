const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const fs = require('fs');
const path = require('path');
const { db, setSetting } = require('./db');
const { embed, money } = require('./utils');
const tickets = require('./tickets');
const subs = require('./subs');
const E = require('./emojis');

const data = new SlashCommandBuilder().setName('admin').setDescription('إدارة المتجر')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((s) => s.setName('ticket-panel').setDescription('إرسال لوحة فتح التذاكر')
    .addChannelOption((o) => o.setName('channel').setDescription('القناة (الحالية افتراضياً)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('subscription-panel').setDescription('إرسال لوحة التحكم بالاشتراكات')
    .addChannelOption((o) => o.setName('channel').setDescription('القناة (الحالية افتراضياً)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('emojis').setDescription('رفع كل الإيموجيات للسيرفر'))
  .addSubcommand((s) => s.setName('config').setDescription('إعدادات المتجر')
    .addChannelOption((o) => o.setName('ticket_category').setDescription('كاتيجوري التذاكر').addChannelTypes(ChannelType.GuildCategory))
    .addRoleOption((o) => o.setName('staff_role').setDescription('رتبة الإدارة'))
    .addRoleOption((o) => o.setName('customer_role').setDescription('رتبة العميل بعد الشراء'))
    .addChannelOption((o) => o.setName('reviews_channel').setDescription('قناة التقييمات').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('log_channel').setDescription('قناة السجلات').addChannelTypes(ChannelType.GuildText))
    .addStringOption((o) => o.setName('payment_info').setDescription('طريقة الدفع (رقم الحساب، الآيبان...)'))
    .addStringOption((o) => o.setName('currency').setDescription('العملة، مثل: ر.س')))
  .addSubcommand((s) => s.setName('category-add').setDescription('إضافة قسم')
    .addStringOption((o) => o.setName('name').setDescription('اسم القسم').setRequired(true)))
  .addSubcommand((s) => s.setName('category-remove').setDescription('حذف قسم')
    .addStringOption((o) => o.setName('category').setDescription('القسم').setAutocomplete(true).setRequired(true)))
  .addSubcommand((s) => s.setName('service-add').setDescription('إضافة خدمة')
    .addStringOption((o) => o.setName('category').setDescription('القسم').setAutocomplete(true).setRequired(true))
    .addStringOption((o) => o.setName('name').setDescription('اسم الخدمة').setRequired(true))
    .addNumberOption((o) => o.setName('price').setDescription('السعر').setRequired(true))
    .addIntegerOption((o) => o.setName('days').setDescription('مدة الاشتراك بالأيام').setRequired(true))
    .addStringOption((o) => o.setName('description').setDescription('وصف قصير'))
    .addAttachmentOption((o) => o.setName('file').setDescription('ملف البوت (.zip أو .js) للخدمات المستضافة')))
  .addSubcommand((s) => s.setName('service-edit').setDescription('تعديل خدمة')
    .addStringOption((o) => o.setName('service').setDescription('الخدمة').setAutocomplete(true).setRequired(true))
    .addStringOption((o) => o.setName('name').setDescription('الاسم'))
    .addNumberOption((o) => o.setName('price').setDescription('السعر'))
    .addIntegerOption((o) => o.setName('days').setDescription('المدة بالأيام'))
    .addStringOption((o) => o.setName('description').setDescription('الوصف'))
    .addAttachmentOption((o) => o.setName('file').setDescription('ملف بوت جديد')))
  .addSubcommand((s) => s.setName('service-remove').setDescription('حذف خدمة')
    .addStringOption((o) => o.setName('service').setDescription('الخدمة').setAutocomplete(true).setRequired(true)))
  .addSubcommand((s) => s.setName('services-list').setDescription('عرض الخدمات'))
  .addSubcommand((s) => s.setName('coupon-add').setDescription('إضافة كوبون خصم')
    .addStringOption((o) => o.setName('code').setDescription('الكود').setRequired(true))
    .addNumberOption((o) => o.setName('percent').setDescription('نسبة الخصم %').setMinValue(1).setMaxValue(100).setRequired(true))
    .addIntegerOption((o) => o.setName('max_uses').setDescription('أقصى عدد استخدام (0 = بدون حد)'))
    .addIntegerOption((o) => o.setName('valid_days').setDescription('صلاحية الكوبون بالأيام (فاضي = بدون انتهاء)')))
  .addSubcommand((s) => s.setName('coupon-remove').setDescription('حذف كوبون')
    .addStringOption((o) => o.setName('code').setDescription('الكود').setAutocomplete(true).setRequired(true)))
  .addSubcommand((s) => s.setName('coupons-list').setDescription('عرض الكوبونات'));

async function saveFile(att) {
  const ext = path.extname(att.name).toLowerCase();
  if (!['.zip', '.js'].includes(ext)) throw new Error('الملف لازم يكون .zip أو .js');
  fs.mkdirSync('data/templates', { recursive: true });
  const p = path.join('data/templates', `${Date.now()}${ext}`);
  fs.writeFileSync(p, Buffer.from(await (await fetch(att.url)).arrayBuffer()));
  return p;
}

async function run(i) {
  const sub = i.options.getSubcommand();
  const o = i.options;
  const say = (c) => i.editReply(c);
  await i.deferReply({ ephemeral: true });
  switch (sub) {
    case 'ticket-panel': {
      const ch = o.getChannel('channel') || i.channel;
      await ch.send(tickets.panelPayload());
      return say(`تم إرسال اللوحة في ${ch}`);
    }
    case 'subscription-panel': {
      const ch = o.getChannel('channel') || i.channel;
      await ch.send(subs.panelPayload());
      return say(`تم إرسال اللوحة في ${ch}`);
    }
    case 'emojis': {
      await say('جاري رفع الإيموجيات، ممكن ياخذ كم دقيقة...');
      return say(E.summary(await E.install(i.client, i.guild)));
    }
    case 'config': {
      const map = { ticket_category: 'getChannel', staff_role: 'getRole', customer_role: 'getRole', log_channel: 'getChannel', reviews_channel: 'getChannel', payment_info: 'getString', currency: 'getString' };
      const done = [];
      for (const [k, fn] of Object.entries(map)) {
        const v = o[fn](k);
        if (v) { setSetting(k, v.id ?? v); done.push(k); }
      }
      return say(done.length ? `تم حفظ: ${done.join('، ')}` : 'ما حددت أي إعداد.');
    }
    case 'category-add': {
      const r = db.prepare('INSERT INTO categories(name) VALUES(?)').run(o.getString('name'));
      return say(`تم إضافة القسم (رقم ${r.lastInsertRowid}).`);
    }
    case 'category-remove': {
      const id = o.getString('category');
      db.prepare('UPDATE services SET active=0 WHERE category_id=?').run(id);
      db.prepare('DELETE FROM categories WHERE id=?').run(id);
      return say('تم حذف القسم وخدماته.');
    }
    case 'service-add': {
      const file = o.getAttachment('file');
      const fp = file ? await saveFile(file).catch((e) => ({ err: e.message })) : null;
      if (fp?.err) return say(fp.err);
      const r = db.prepare('INSERT INTO services(category_id,name,description,price,duration_days,file_path) VALUES(?,?,?,?,?,?)')
        .run(o.getString('category'), o.getString('name'), o.getString('description'), o.getNumber('price'), o.getInteger('days'), fp);
      return say(`تم إضافة الخدمة (رقم ${r.lastInsertRowid})${fp ? ' مع ملف البوت' : ''}.`);
    }
    case 'service-edit': {
      const id = o.getString('service');
      const file = o.getAttachment('file');
      const fp = file ? await saveFile(file).catch((e) => ({ err: e.message })) : null;
      if (fp?.err) return say(fp.err);
      const cols = { name: o.getString('name'), price: o.getNumber('price'), duration_days: o.getInteger('days'), description: o.getString('description'), file_path: fp };
      for (const [k, v] of Object.entries(cols)) if (v !== null && v !== undefined) db.prepare(`UPDATE services SET ${k}=? WHERE id=?`).run(v, id);
      return say('تم التعديل.');
    }
    case 'service-remove':
      db.prepare('UPDATE services SET active=0 WHERE id=?').run(o.getString('service'));
      return say('تم حذف الخدمة.');
    case 'services-list': {
      const l = db.prepare('SELECT s.*, c.name cat FROM services s LEFT JOIN categories c ON c.id=s.category_id WHERE s.active=1').all();
      return say({ embeds: [embed('الخدمات', l.map((s) => `**#${s.id}** ${s.cat || '-'} / ${s.name} • ${money(s.price)} • ${s.duration_days} يوم${s.file_path ? ' • مستضاف' : ''}`).join('\n') || 'لا يوجد')] });
    }
    case 'coupon-add': {
      const days = o.getInteger('valid_days');
      try {
        db.prepare('INSERT INTO coupons(code,percent,max_uses,expires_at) VALUES(?,?,?,?)')
          .run(o.getString('code').toUpperCase(), o.getNumber('percent'), o.getInteger('max_uses') || 0, days ? Date.now() + days * 86400000 : null);
      } catch { return say('الكود موجود من قبل.'); }
      return say('تم إضافة الكوبون.');
    }
    case 'coupon-remove':
      db.prepare('DELETE FROM coupons WHERE code=?').run(o.getString('code'));
      return say('تم حذف الكوبون.');
    case 'coupons-list': {
      const l = db.prepare('SELECT * FROM coupons').all();
      return say({ embeds: [embed('الكوبونات', l.map((c) => `\`${c.code}\` ${c.percent}% • استخدام ${c.uses}/${c.max_uses || '∞'}${c.expires_at ? ` • ينتهي <t:${Math.floor(c.expires_at / 1000)}:R>` : ''}`).join('\n') || 'لا يوجد')] });
    }
  }
}

async function autocomplete(i) {
  const f = i.options.getFocused(true);
  const q = String(f.value).toLowerCase();
  let rows = [];
  if (f.name === 'category') rows = db.prepare('SELECT id value, name FROM categories').all();
  else if (f.name === 'service') rows = db.prepare(`SELECT s.id value, (c.name || ' / ' || s.name) name FROM services s LEFT JOIN categories c ON c.id=s.category_id WHERE s.active=1`).all();
  else if (f.name === 'code') rows = db.prepare('SELECT code value, code name FROM coupons').all();
  return i.respond(rows.filter((r) => String(r.name).toLowerCase().includes(q)).slice(0, 25).map((r) => ({ name: String(r.name).slice(0, 100), value: String(r.value) })));
}

module.exports = { data, run, autocomplete, saveFile };
