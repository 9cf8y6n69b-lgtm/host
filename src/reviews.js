const { SlashCommandBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { getSetting } = require('./db');
const { embed, isStaff, row, reply } = require('./utils');
const E = require('./emojis');

const data = new SlashCommandBuilder().setName('rate').setDescription('طلب تقييم من عضو (للإدارة)')
  .addUserOption((o) => o.setName('member').setDescription('العضو اللي تبي تقييمه').setRequired(true));

const LABELS = { 5: 'ممتاز', 4: 'جيد جداً', 3: 'جيد', 2: 'مقبول', 1: 'سيء' };
const stars = (n) => E('star').repeat(n);

// يرسل للعضو رسالة فيها اختيار عدد النجوم
function prompt(channel, memberId, staffId) {
  return channel.send({
    content: `<@${memberId}>`,
    embeds: [embed(`${E('rating')} قيّم تجربتك`, 'كم نجمة تعطي خدمتنا؟ بعد الاختيار تقدر تكتب رأيك إذا حبيت.')],
    components: [row(new StringSelectMenuBuilder().setCustomId(`rv:stars:${memberId}:${staffId}`).setPlaceholder('اختر عدد النجوم').addOptions(
      [5, 4, 3, 2, 1].map((n) => ({ label: `${n} - ${LABELS[n]}`, value: String(n), emoji: E('star') })),
    ))],
  });
}

async function command(i) {
  if (!isStaff(i.member)) return i.reply({ content: 'للإدارة فقط.', ephemeral: true });
  const m = i.options.getUser('member');
  if (m.bot) return i.reply({ content: 'اختر عضو مو بوت.', ephemeral: true });
  await prompt(i.channel, m.id, i.user.id);
  return i.reply({ content: 'تم إرسال طلب التقييم.', ephemeral: true });
}

async function handle(i, [action, memberId, staffId, n]) {
  if (i.user.id !== memberId) return reply(i, { content: 'هذا التقييم مو لك.' });
  if (action === 'stars') {
    return i.showModal(new ModalBuilder().setCustomId(`rv:modal:${memberId}:${staffId}:${i.values[0]}`).setTitle('رأيك (اختياري)').addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('comment').setLabel('اكتب رأيك إذا تبي').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500))));
  }
  if (action === 'modal') {
    const count = Math.min(5, Math.max(1, Number(n)));
    const comment = i.fields.getTextInputValue('comment').trim();
    const e = embed(`${E('rating')} تقييم جديد`)
      .setThumbnail(i.user.displayAvatarURL())
      .addFields(
        { name: 'العضو', value: `<@${memberId}>`, inline: true },
        { name: 'الإدارة', value: `<@${staffId}>`, inline: true },
        { name: 'التقييم', value: `${stars(count)} (${count}/5)` },
        { name: 'الرأي', value: comment || 'بدون تعليق' },
      );
    const target = (getSetting('reviews_channel') && (await i.client.channels.fetch(getSetting('reviews_channel')).catch(() => null))) || i.channel;
    await target.send({ embeds: [e] });
    return i.update({ content: `${E('check_circle')} شكراً لتقييمك!`, embeds: [], components: [] });
  }
}

module.exports = { data, command, handle, prompt };
