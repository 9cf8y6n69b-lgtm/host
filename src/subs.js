const { ButtonStyle: S, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { db, encrypt, decrypt } = require('./db');
const { embed, btn, row, asset, reply, log } = require('./utils');
const hosting = require('./hosting');
const tickets = require('./tickets');
const orders = require('./orders');
const E = require('./emojis');

const DAY = 86400000;
const getSub = (id) => db.prepare('SELECT * FROM subscriptions WHERE id=?').get(id);
const input = (id, label, style = TextInputStyle.Short) =>
  new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(true));
const STATUS = { active: 'نشط', paused: 'موقوف مؤقتاً', expired: 'منتهي' };

function panel(sub) {
  const running = hosting.isRunning(sub.id);
  const e = embed(`${E('settings')} التحكم باشتراكك #${sub.id}`)
    .setImage('attachment://subscription_banner.png')
    .addFields(
      { name: 'البوت', value: sub.bot_name || '-', inline: true },
      { name: 'الحالة', value: `${STATUS[sub.status] || sub.status}${sub.status === 'active' ? (running ? ' (يعمل)' : ' (يبدأ...)') : ''}`, inline: true },
      { name: 'ينتهي', value: `<t:${Math.floor(sub.expires_at / 1000)}:R>`, inline: true },
      { name: 'السيرفر', value: `\`${sub.guild_id}\``, inline: true },
    );
  const expired = sub.status === 'expired';
  return {
    embeds: [e],
    files: [asset('subscription_banner.png')],
    components: [
      row(btn(`sb:name:${sub.id}`, 'تغيير الاسم', S.Secondary, 'tag').setDisabled(expired),
          btn(`sb:avatar:${sub.id}`, 'تغيير الصورة', S.Secondary, 'images').setDisabled(expired)),
      row(sub.status === 'paused'
            ? btn(`sb:resume:${sub.id}`, 'تشغيل', S.Secondary, 'speed')
            : btn(`sb:pause:${sub.id}`, 'إيقاف مؤقت', S.Secondary, 'clock').setDisabled(expired),
          btn(`sb:renew:${sub.id}`, 'تجديد', S.Secondary, 'renew'),
          btn(`sb:delete:${sub.id}`, 'حذف', S.Secondary, 'trash')),
    ],
  };
}

// لوحة عامة: صورة + زر، والعضو يضغط ويظهر له اشتراكه (أو ما عندك اشتراك)
function panelPayload() {
  return { files: [asset('subscription_banner.png')], components: [row(btn('sb:open', 'التحكم باشتراكك', S.Secondary, 'settings'))] };
}

async function command(i) {
  const list = db.prepare("SELECT * FROM subscriptions WHERE user_id=? AND status!='deleted'").all(i.user.id);
  if (!list.length) return i.reply({ content: 'ماعندك اشتراك.', ephemeral: true });
  if (list.length === 1) return i.reply({ ...panel(list[0]), ephemeral: true });
  return i.reply({
    ephemeral: true,
    embeds: [embed(`${E('server')} اشتراكاتك`, 'اختر الاشتراك اللي تبي تتحكم فيه.')],
    components: [row(new StringSelectMenuBuilder().setCustomId('sb:pick').setPlaceholder('اختر اشتراك').addOptions(
      list.slice(0, 25).map((s) => ({ label: `#${s.id} ${s.bot_name || 'بوت'}`, value: String(s.id), description: STATUS[s.status] })),
    ))],
  });
}

async function setup(i, order) {
  if (order.user_id !== i.user.id) return reply(i, { content: 'هذا مو طلبك.' });
  if (order.status !== 'paid') return reply(i, { content: 'الإعداد تم من قبل أو الدفع غير مؤكد.' });
  return i.showModal(new ModalBuilder().setCustomId(`sb:setupModal:${order.id}`).setTitle('إعداد البوت').addComponents(
    input('token', 'توكن البوت'), input('guild', 'ايدي السيرفر')));
}

async function setupSubmit(i, order) {
  await i.deferReply({ ephemeral: true });
  if (order.user_id !== i.user.id || order.status !== 'paid') return i.editReply('الطلب غير متاح للإعداد.');
  const token = i.fields.getTextInputValue('token').trim();
  const guild = i.fields.getTextInputValue('guild').trim();
  if (!/^\d{17,20}$/.test(guild)) return i.editReply('ايدي السيرفر غير صحيح.');

  const me = await hosting.api('/users/@me', token).catch(() => null);
  if (!me?.ok) return i.editReply('التوكن غير صحيح، تأكد منه وحاول مرة ثانية.');
  const bot = await me.json();
  const guilds = await (await hosting.api('/users/@me/guilds?limit=200', token)).json().catch(() => []);
  if (!Array.isArray(guilds) || !guilds.some((g) => g.id === guild)) {
    const invite = `https://discord.com/oauth2/authorize?client_id=${bot.id}&scope=bot%20applications.commands&permissions=8&guild_id=${guild}`;
    return i.editReply(`البوت **${bot.username}** مو موجود في السيرفر. ادخله من هنا ثم اضغط إعداد البوت مرة ثانية:\n${invite}`);
  }
  if (db.prepare("SELECT 1 FROM subscriptions WHERE bot_id=? AND status!='deleted'").get(bot.id))
    return i.editReply('هذا البوت مسجل في اشتراك ثاني.');

  db.prepare("UPDATE orders SET status='setting_up' WHERE id=?").run(order.id);
  const service = db.prepare('SELECT * FROM services WHERE id=?').get(order.service_id);
  const r = db.prepare('INSERT INTO subscriptions(user_id,order_id,service_id,bot_id,bot_name,token_enc,guild_id,expires_at,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(i.user.id, order.id, order.service_id, bot.id, bot.username, encrypt(token), guild, Date.now() + service.duration_days * DAY, Date.now());
  const sub = getSub(r.lastInsertRowid);
  try {
    await i.editReply(`${E('clock')} جاري تجهيز البوت وتشغيله، انتظر شوي...`);
    await hosting.deploy(sub, service, token);
    hosting.start(sub.id);
    db.prepare("UPDATE orders SET status='done', sub_id=? WHERE id=?").run(sub.id, order.id);
    log(i.client, embed('بوت جديد شغال', `<@${i.user.id}> • ${bot.username} • اشتراك #${sub.id}`));
    await i.channel.send(`${E('check_circle')} <@${i.user.id}> تم تشغيل بوتك **${bot.username}**. تتحكم فيه بأمر \`/subscription\`.`);
    return i.editReply('تم التشغيل بنجاح.');
  } catch (err) {
    console.error(err);
    hosting.remove(sub);
    db.prepare('DELETE FROM subscriptions WHERE id=?').run(sub.id);
    db.prepare("UPDATE orders SET status='paid' WHERE id=?").run(order.id);
    return i.editReply('صار خطأ أثناء التجهيز. تقدر تحاول مرة ثانية أو تتواصل مع الإدارة.');
  }
}

async function applyRenewal(client, order) {
  const sub = getSub(order.sub_id);
  const service = db.prepare('SELECT * FROM services WHERE id=?').get(order.service_id);
  if (!sub || !service) return;
  const base = Math.max(Date.now(), sub.expires_at);
  db.prepare('UPDATE subscriptions SET expires_at=?, warned=0 WHERE id=?').run(base + service.duration_days * DAY, sub.id);
  if (sub.status === 'expired') {
    db.prepare("UPDATE subscriptions SET status='active' WHERE id=?").run(sub.id);
    hosting.start(sub.id);
  }
}

async function handle(i, [action, arg]) {
  if (action === 'open') return command(i);
  if (action === 'setup') return setup(i, db.prepare('SELECT * FROM orders WHERE id=?').get(arg));
  if (action === 'setupModal') return setupSubmit(i, db.prepare('SELECT * FROM orders WHERE id=?').get(arg));
  const id = action === 'pick' ? i.values[0] : arg;
  const sub = getSub(id);
  if (!sub || sub.user_id !== i.user.id || sub.status === 'deleted') return reply(i, { content: 'الاشتراك غير موجود.' });

  switch (action) {
    case 'pick': case 'back': return i.update(panel(sub));
    case 'name':
      return i.showModal(new ModalBuilder().setCustomId(`sb:nameModal:${sub.id}`).setTitle('تغيير اسم البوت').addComponents(input('v', 'الاسم الجديد')));
    case 'avatar':
      return i.showModal(new ModalBuilder().setCustomId(`sb:avatarModal:${sub.id}`).setTitle('تغيير صورة البوت').addComponents(input('v', 'رابط الصورة (png/jpg/gif)')));
    case 'nameModal': case 'avatarModal': {
      await i.deferReply({ ephemeral: true });
      const v = i.fields.getTextInputValue('v').trim();
      const body = {};
      if (action === 'nameModal') body.username = v;
      else {
        const res = await fetch(v).catch(() => null);
        const type = res?.headers.get('content-type') || '';
        if (!res?.ok || !/^image\/(png|jpe?g|gif|webp)/.test(type)) return i.editReply('الرابط ما يعطي صورة صحيحة.');
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 8 * 1024 * 1024) return i.editReply('الصورة كبيرة.');
        body.avatar = `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
      }
      const r = await hosting.api('/users/@me', decrypt(sub.token_enc), { method: 'PATCH', body: JSON.stringify(body) });
      if (!r.ok) return i.editReply('ما قدرت أغير، ديسكورد يحدد عدد مرات تغيير الاسم. حاول بعد شوي.');
      const u = await r.json();
      db.prepare('UPDATE subscriptions SET bot_name=? WHERE id=?').run(u.username, sub.id);
      return i.editReply('تم التغيير بنجاح.');
    }
    case 'pause':
      hosting.stop(sub.id);
      db.prepare("UPDATE subscriptions SET status='paused' WHERE id=?").run(sub.id);
      return i.update(panel(getSub(sub.id)));
    case 'resume':
      if (sub.expires_at < Date.now()) return reply(i, { content: 'الاشتراك منتهي، جدده أولاً.' });
      db.prepare("UPDATE subscriptions SET status='active' WHERE id=?").run(sub.id);
      hosting.start(sub.id);
      return i.update(panel(getSub(sub.id)));
    case 'delete':
      return i.update({
        embeds: [embed(`${E('warning')} تأكيد الحذف`, 'راح يتم حذف بوتك وملفاته نهائياً ولا يمكن التراجع. متأكد؟')],
        files: [],
        components: [row(btn(`sb:delok:${sub.id}`, 'نعم، احذف', S.Secondary, 'trash'), btn(`sb:back:${sub.id}`, 'رجوع', S.Secondary, 'undo'))],
      });
    case 'delok':
      hosting.remove(sub);
      db.prepare("UPDATE subscriptions SET status='deleted', token_enc='' WHERE id=?").run(sub.id);
      log(i.client, embed('اشتراك محذوف', `#${sub.id} حذفه <@${i.user.id}>`));
      return i.update({ content: 'تم حذف اشتراكك.', embeds: [], components: [], files: [] });
    case 'renew': {
      await i.deferReply({ ephemeral: true });
      const { channel, created } = await tickets.ensureChannel(i.guild, i.user);
      if (created) await tickets.welcome(channel, i.user);
      const o = orders.newOrder({ userId: i.user.id, serviceId: sub.service_id, channelId: channel.id, kind: 'renew', subId: sub.id });
      await channel.send({ content: `<@${i.user.id}>`, ...orders.summary(o) });
      return i.editReply(`أكمل التجديد من هنا: ${channel}`);
    }
  }
}

// تشغيل دوري: انتهاء الاشتراكات وتنبيه قبل الانتهاء
function startScheduler(client) {
  const tick = async () => {
    const now = Date.now();
    for (const s of db.prepare("SELECT * FROM subscriptions WHERE status='active' AND expires_at<?").all(now)) {
      hosting.stop(s.id);
      db.prepare("UPDATE subscriptions SET status='expired' WHERE id=?").run(s.id);
      client.users.fetch(s.user_id).then((u) => u.send(`${E('warning')} انتهى اشتراك بوتك **${s.bot_name}**. جدده من أمر /subscription.`)).catch(() => {});
    }
    for (const s of db.prepare("SELECT * FROM subscriptions WHERE status='active' AND warned=0 AND expires_at<?").all(now + 3 * DAY)) {
      db.prepare('UPDATE subscriptions SET warned=1 WHERE id=?').run(s.id);
      client.users.fetch(s.user_id).then((u) => u.send(`${E('bell')} اشتراك بوتك **${s.bot_name}** ينتهي قريباً <t:${Math.floor(s.expires_at / 1000)}:R>. جدده من /subscription.`)).catch(() => {});
    }
  };
  setInterval(tick, 5 * 60 * 1000);
  tick();
}

module.exports = { handle, command, panelPayload, applyRenewal, startScheduler };
