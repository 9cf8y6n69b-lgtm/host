const { ChannelType, PermissionFlagsBits: P, ButtonStyle: S, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { db, getSetting } = require('./db');
const { embed, isStaff, btn, row, asset, log, reply } = require('./utils');
const E = require('./emojis');

const TYPES = {
  order: { label: 'طلب جديد', desc: 'طلب بوت او خدمه', emoji: 'order_new', prefix: 'طلب', text: 'اضغط **طلب** عشان تختار الخدمة اللي تبيها.' },
  issue: { label: 'مشكلة فنية', desc: 'مشاكل واجهتك من احد الخدمات', emoji: 'tech_issue', prefix: 'مشكلة', text: 'اشرح مشكلتك بالتفصيل وأرفق صور إذا تقدر، وراح تتواصل معك الإدارة.' },
  ask: { label: 'استفسار', desc: 'استفسار عن خدمه', emoji: 'inquiry', prefix: 'استفسار', text: 'اكتب استفسارك وراح تتواصل معك الإدارة.' },
};

// اللوحة: صورة التذاكر + قائمة الأقسام فقط
function panelPayload() {
  return {
    components: [row(new StringSelectMenuBuilder().setCustomId('tk:open').setPlaceholder('اختر نوع التذكرة').addOptions(
      Object.entries(TYPES).map(([value, t]) => ({ label: t.label, description: t.desc, value, emoji: E(t.emoji) })),
    ))],
    files: [asset('ticket_banner.png')],
  };
}

async function ensureChannel(guild, user, type = 'order') {
  const ex = db.prepare("SELECT * FROM tickets WHERE user_id=? AND status='open'").get(user.id);
  if (ex) {
    const ch = await guild.channels.fetch(ex.channel_id).catch(() => null);
    if (ch) return { channel: ch, created: false };
    db.prepare("UPDATE tickets SET status='closed' WHERE channel_id=?").run(ex.channel_id);
  }
  const staff = getSetting('staff_role');
  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  const overwrites = [
    { id: guild.id, deny: [P.ViewChannel] },
    { id: user.id, allow },
    { id: guild.members.me.id, allow: [...allow, P.ManageChannels, P.ManageRoles] },
  ];
  if (staff) overwrites.push({ id: staff, allow: [...allow, P.ManageMessages] });
  const channel = await guild.channels.create({
    name: `${TYPES[type].prefix}-${user.username}`.slice(0, 90),
    type: ChannelType.GuildText,
    parent: getSetting('ticket_category') || null,
    permissionOverwrites: overwrites,
  });
  db.prepare('INSERT INTO tickets(channel_id,user_id,type,created) VALUES(?,?,?,?)').run(channel.id, user.id, type, Date.now());
  return { channel, created: true };
}

async function welcome(channel, user, type = 'order') {
  const t = TYPES[type];
  const staff = getSetting('staff_role');
  await channel.send({
    content: `<@${user.id}> ${staff ? `<@&${staff}>` : ''}`,
    embeds: [embed(`${E(t.emoji)} ${t.label}`, `أهلاً فيك في Norv Store\n${t.text}`).setThumbnail('attachment://logo.png')],
    components: [row(
      btn('tk:close', 'اغلاق', S.Secondary, 'x_circle'),
      btn('tk:rename', 'تسمية', S.Secondary, 'tag'),
      btn('tk:call', 'استدعاء العضو', S.Secondary, 'bell'),
      btn('od:start', 'طلب', S.Secondary, 'cart'),
    )],
    files: [asset('logo.png')],
  });
}

async function handle(i, [action]) {
  const t = db.prepare('SELECT * FROM tickets WHERE channel_id=?').get(i.channelId);
  switch (action) {
    case 'open': {
      await i.deferReply({ ephemeral: true });
      i.message.edit({ components: panelPayload().components }).catch(() => {}); // يرجع القائمة بدون اختيار
      const type = TYPES[i.values[0]] ? i.values[0] : 'order';
      const { channel, created } = await ensureChannel(i.guild, i.user, type);
      if (created) await welcome(channel, i.user, type);
      log(i.client, embed('تذكرة جديدة', `${i.user} فتح ${channel}`));
      return i.editReply(created ? `تم فتح تذكرتك: ${channel}` : `عندك تذكرة مفتوحة: ${channel}`);
    }
    case 'close': {
      if (!t) return reply(i, { content: 'هذي مو تذكرة.' });
      if (!isStaff(i.member) && i.user.id !== t.user_id) return reply(i, { content: 'ما عندك صلاحية.' });
      await i.reply('تم الإغلاق، راح تنحذف القناة خلال 5 ثواني.');
      db.prepare("UPDATE tickets SET status='closed' WHERE channel_id=?").run(i.channelId);
      log(i.client, embed('تذكرة مغلقة', `${i.channel.name} أغلقها ${i.user}`));
      return setTimeout(() => i.channel.delete().catch(() => {}), 5000);
    }
    case 'rename': {
      if (!isStaff(i.member)) return reply(i, { content: 'للإدارة فقط.' });
      return i.showModal(new ModalBuilder().setCustomId('tk:renameModal').setTitle('تسمية التذكرة').addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('الاسم الجديد').setStyle(TextInputStyle.Short).setMaxLength(90).setRequired(true))));
    }
    case 'renameModal': {
      const name = i.fields.getTextInputValue('name').replace(/\s+/g, '-');
      await i.channel.setName(name).catch(() => {});
      return reply(i, { content: `تم تغيير الاسم إلى ${name}` });
    }
    case 'call': {
      if (!isStaff(i.member)) return reply(i, { content: 'للإدارة فقط.' });
      if (!t) return reply(i, { content: 'هذي مو تذكرة.' });
      const dm = await i.client.users.fetch(t.user_id).then((u) => u.send(`${E('bell')} الإدارة تستدعيك في التذكرة: ${i.channel}`)).then(() => true).catch(() => false);
      return i.reply(`<@${t.user_id}> الإدارة تستدعيك ${dm ? '(وصلته رسالة خاصة)' : ''}`);
    }
  }
}

module.exports = { handle, panelPayload, ensureChannel, welcome };
