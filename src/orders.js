const { ButtonStyle: S, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { db, getSetting } = require('./db');
const { embed, isStaff, money, btn, row, log, reply } = require('./utils');
const E = require('./emojis');

const svcOf = (id) => db.prepare('SELECT s.*, c.name AS cat FROM services s LEFT JOIN categories c ON c.id=s.category_id WHERE s.id=?').get(id);

function summary(order) {
  const s = svcOf(order.service_id);
  const e = embed(`${E('receipt')} ملخص الطلب #${order.id}`)
    .addFields(
      { name: 'الخدمة', value: `${s.cat ? s.cat + ' / ' : ''}${s.name}`, inline: true },
      { name: 'المدة', value: order.kind === 'renew' ? `تجديد ${s.duration_days} يوم` : `${s.duration_days} يوم`, inline: true },
      { name: 'السعر', value: money(order.price), inline: true },
    );
  if (order.coupon) e.addFields({ name: `${E('discount')} كوبون ${order.coupon}`, value: `- ${money(order.discount)}`, inline: true });
  e.addFields({ name: 'الإجمالي', value: `**${money(order.total)}**`, inline: true });
  return {
    embeds: [e],
    components: [row(
      btn(`od:coupon:${order.id}`, 'كوبون خصم', S.Secondary, 'discount'),
      btn(`od:confirm:${order.id}`, 'تأكيد الطلب', S.Secondary, 'check'),
      btn(`od:cancel:${order.id}`, 'إلغاء', S.Secondary, 'x_circle'),
    )],
  };
}

function newOrder({ userId, serviceId, channelId, kind = 'new', subId = null }) {
  const s = svcOf(serviceId);
  const r = db.prepare('INSERT INTO orders(user_id,service_id,channel_id,price,total,kind,sub_id,created) VALUES(?,?,?,?,?,?,?,?)')
    .run(userId, serviceId, channelId, s.price, s.price, kind, subId, Date.now());
  return db.prepare('SELECT * FROM orders WHERE id=?').get(r.lastInsertRowid);
}

async function handle(i, [action, arg]) {
  const order = ['coupon', 'couponModal', 'confirm', 'cancel', 'paid', 'done'].includes(action)
    ? db.prepare('SELECT * FROM orders WHERE id=?').get(arg) : null;
  if (order && !['paid', 'done'].includes(action) && i.user.id !== order.user_id && !isStaff(i.member))
    return reply(i, { content: 'هذا مو طلبك.' });

  switch (action) {
    case 'start': {
      if (!db.prepare('SELECT 1 FROM tickets WHERE channel_id=?').get(i.channelId)) return reply(i, { content: 'استخدم الزر داخل تذكرة.' });
      const cats = db.prepare('SELECT c.* FROM categories c WHERE c.active=1 AND EXISTS (SELECT 1 FROM services s WHERE s.category_id=c.id AND s.active=1) LIMIT 25').all();
      if (!cats.length) return reply(i, { content: 'ما فيه خدمات متوفرة حالياً.' });
      return i.reply({
        embeds: [embed(`${E('store')} اختر القسم`)],
        components: [row(new StringSelectMenuBuilder().setCustomId('od:cat').setPlaceholder('اختر القسم').addOptions(cats.map((c) => ({ label: c.name, value: String(c.id), emoji: E('package') }))))],
      });
    }
    case 'cat': {
      const list = db.prepare('SELECT * FROM services WHERE category_id=? AND active=1 LIMIT 25').all(i.values[0]);
      if (!list.length) return i.update({ content: 'القسم فاضي.', embeds: [], components: [] });
      return i.update({
        embeds: [embed(`${E('cart')} اختر الخدمة`)],
        components: [row(new StringSelectMenuBuilder().setCustomId('od:svc').setPlaceholder('اختر الخدمة').addOptions(list.map((s) => ({
          label: s.name.slice(0, 100), value: String(s.id), description: `${money(s.price)} • ${s.duration_days} يوم${s.description ? ' • ' + s.description : ''}`.slice(0, 100), emoji: E('bot'),
        }))))],
      });
    }
    case 'svc': {
      const o = newOrder({ userId: i.user.id, serviceId: Number(i.values[0]), channelId: i.channelId });
      return i.update(summary(o));
    }
    case 'coupon':
      return i.showModal(new ModalBuilder().setCustomId(`od:couponModal:${order.id}`).setTitle('كوبون الخصم').addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('code').setLabel('كود الكوبون').setStyle(TextInputStyle.Short).setRequired(true))));
    case 'couponModal': {
      if (order.status !== 'draft') return reply(i, { content: 'ما تقدر تغير الطلب الحين.' });
      const code = i.fields.getTextInputValue('code').trim().toUpperCase();
      const c = db.prepare('SELECT * FROM coupons WHERE code=?').get(code);
      if (!c || (c.expires_at && c.expires_at < Date.now()) || (c.max_uses && c.uses >= c.max_uses))
        return reply(i, { content: 'الكوبون غير صحيح أو منتهي.' });
      const discount = Math.round(order.price * c.percent) / 100;
      db.prepare('UPDATE orders SET coupon=?, discount=?, total=? WHERE id=?').run(code, discount, Math.max(0, order.price - discount), order.id);
      return i.update(summary(db.prepare('SELECT * FROM orders WHERE id=?').get(order.id)));
    }
    case 'cancel':
      db.prepare("UPDATE orders SET status='cancelled' WHERE id=? AND status='draft'").run(order.id);
      return i.update({ content: 'تم إلغاء الطلب.', embeds: [], components: [] });
    case 'confirm': {
      if (order.status !== 'draft') return reply(i, { content: 'الطلب مؤكد من قبل.' });
      db.prepare("UPDATE orders SET status='pending' WHERE id=?").run(order.id);
      if (order.coupon) db.prepare('UPDATE coupons SET uses=uses+1 WHERE code=?').run(order.coupon);
      await i.update({ ...summary(order), components: [] });
      const staff = getSetting('staff_role');
      const info = getSetting('payment_info') || 'تواصل مع الإدارة لمعرفة طريقة الدفع.';
      await i.channel.send({
        content: staff ? `<@&${staff}>` : undefined,
        embeds: [embed(`${E('card')} الدفع للطلب #${order.id}`, `المبلغ المطلوب: **${money(order.total)}**\n\n${info}\n\nبعد التحويل أرسل الإيصال هنا وانتظر تأكيد الإدارة.`)],
        components: [row(btn(`od:paid:${order.id}`, 'تأكيد الدفع', S.Secondary, 'check_circle'))],
      });
      return log(i.client, embed('طلب جديد', `#${order.id} من <@${order.user_id}> بمبلغ ${money(order.total)}`));
    }
    case 'paid': {
      if (!isStaff(i.member)) return reply(i, { content: 'للإدارة فقط.' });
      if (order.status !== 'pending') return reply(i, { content: 'الطلب مو بانتظار الدفع.' });
      db.prepare("UPDATE orders SET status='paid' WHERE id=?").run(order.id);
      await i.update({ components: [] });
      const roleId = getSetting('customer_role');
      if (roleId) i.guild.members.fetch(order.user_id).then((m) => m.roles.add(roleId)).catch(() => {});
      const s = svcOf(order.service_id);
      log(i.client, embed('تم تأكيد دفع', `#${order.id} بواسطة ${i.user}`));
      if (order.kind === 'renew') {
        const subs = require('./subs');
        await subs.applyRenewal(i.client, order);
        db.prepare("UPDATE orders SET status='done' WHERE id=?").run(order.id);
        return i.channel.send(`<@${order.user_id}> ${E('check_circle')} تم تجديد اشتراكك بنجاح.`);
      }
      if (s.file_path) {
        return i.channel.send({
          content: `<@${order.user_id}>`,
          embeds: [embed(`${E('check_circle')} تم تأكيد الدفع`, 'اضغط الزر وحط توكن البوت وايدي السيرفر، وراح نتحقق ونشغل البوت لك على الاستضافة.')],
          components: [row(btn(`sb:setup:${order.id}`, 'إعداد البوت', S.Secondary, 'key'))],
        });
      }
      db.prepare("UPDATE orders SET status='in_progress' WHERE id=?").run(order.id);
      return i.channel.send({
        content: `<@${order.user_id}>`,
        embeds: [embed(`${E('check_circle')} تم تأكيد الدفع`, 'بدأنا بتنفيذ طلبك، وراحت تتواصل معك الإدارة بالتفاصيل.')],
        components: [row(btn(`od:done:${order.id}`, 'تم التسليم', S.Secondary, 'package'))],
      });
    }
    case 'done': {
      if (!isStaff(i.member)) return reply(i, { content: 'للإدارة فقط.' });
      db.prepare("UPDATE orders SET status='done' WHERE id=?").run(order.id);
      await i.update({ components: [] });
      await i.channel.send(`<@${order.user_id}> ${E('check_circle')} تم تسليم طلبك #${order.id}. شكراً لثقتك بـ Norv Store!`);
      return require('./reviews').prompt(i.channel, order.user_id, i.user.id);
    }
  }
}

module.exports = { handle, summary, newOrder };
