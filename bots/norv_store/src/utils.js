const { EmbedBuilder, PermissionFlagsBits, ButtonBuilder, ActionRowBuilder, AttachmentBuilder } = require('discord.js');
const { getSetting } = require('./db');
const E = require('./emojis');

const COLOR = 0xc9b08f;
const embed = (title, desc) => {
  const e = new EmbedBuilder().setColor(COLOR).setFooter({ text: 'Norv Store' });
  if (title) e.setTitle(title);
  if (desc) e.setDescription(desc);
  return e;
};
const isStaff = (m) => {
  const r = getSetting('staff_role');
  return m.permissions.has(PermissionFlagsBits.Administrator) || (r && m.roles.cache.has(r));
};
const money = (n) => `${Number(n).toFixed(2).replace(/\.00$/, '')} ${getSetting('currency') || 'ر.س'}`;
const btn = (id, label, style, emoji) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (emoji) b.setEmoji(E(emoji));
  return b;
};
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const asset = (name) => new AttachmentBuilder(`assets/${name}`, { name });
const log = async (client, e) => {
  const id = getSetting('log_channel');
  if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null);
  ch?.send({ embeds: [e] }).catch(() => {});
};
const reply = (i, o) => (i.deferred || i.replied ? i.followUp({ ...o, ephemeral: true }) : i.reply({ ...o, ephemeral: true }));

module.exports = { embed, isStaff, money, btn, row, asset, log, reply, COLOR };
