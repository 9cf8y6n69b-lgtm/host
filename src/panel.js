const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const cfg = require('./config');
const manager = require('./manager');
const { describePresence } = require('./presence');

const text = (s) => new TextDisplayBuilder().setContent(s);
const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

// كل الأزرار Secondary = رمادية
const btn = (id, label, emoji, disabled = false) =>
  new ButtonBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setEmoji(emoji)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);

function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}ي ${h}س`;
  if (h) return `${h}س ${m}د`;
  if (m) return `${m}د`;
  return `${s}ث`;
}

/** يبني لوحة Components V2 رمادية. selected = اسم الملف المحدد أو null */
function buildPanel(selected) {
  const files = manager.listFiles();
  if (selected && !files.includes(selected)) selected = null;
  const info = selected ? manager.info(selected) : null;

  const c = new ContainerBuilder().setAccentColor(cfg.accent);

  c.addTextDisplayComponents(
    text('# 🎛️ لوحة تحكم البوتات\nاختر ملف البوت من القائمة، ثم اضغط **فعّل البوت**.'),
  );
  c.addSeparatorComponents(sep());

  const list = files.length
    ? files
        .map((f) => `${manager.isRunning(f) ? '🟢' : '⚫'} ${manager.info(f).isDir ? '📦' : '📄'} \`${f}\``)
        .join('\n')
    : '_لا توجد ملفات داخل مجلد `bots` — استخدم `/upload` وارفع ملف أو zip._';
  c.addTextDisplayComponents(text(`### 📂 الملفات (${files.length})\n${list}`));

  const selectable = files.filter((f) => f.length <= 100).slice(0, 25);
  if (selectable.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('bm:select')
      .setPlaceholder('📁 اختر ملف البوت')
      .addOptions(
        selectable.map((f) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(f)
            .setValue(f)
            .setDescription(
              `${manager.info(f).isDir ? 'مشروع zip • ' : ''}${manager.isRunning(f) ? 'يعمل الآن' : 'متوقف'}`,
            )
            .setEmoji(manager.isRunning(f) ? '🟢' : '⚫')
            .setDefault(f === selected),
        ),
      );
    c.addActionRowComponents(new ActionRowBuilder().addComponents(menu));
  }

  c.addSeparatorComponents(sep());

  if (info) {
    const state = info.running
      ? `🟢 يعمل منذ ${fmtUptime(info.uptimeMs)} (PID ${info.pid})`
      : '⚫ متوقف';
    c.addTextDisplayComponents(
      text(
        `### 📄 الملف المحدد\n` +
          `**الاسم:** \`${selected}\`\n` +
          `**النوع:** ${info.kind}${info.isDir ? ' (مشروع zip)' : ''}\n` +
          (info.isDir ? `**الملف الرئيسي:** \`${info.entry}\`\n` : '') +
          `**الحالة:** ${state}\n` +
          `**التوكن:** ${info.hasToken ? '✅ مضبوط' : '❌ غير مضبوط'}\n` +
          `**حالة البوت:** ${describePresence(info.presence)}`,
      ),
    );
  } else {
    c.addTextDisplayComponents(text('### 📄 الملف المحدد\n_لم تختر ملفاً بعد._'));
  }

  c.addSeparatorComponents(sep());

  const none = !selected;
  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      btn('bm:start', 'فعّل البوت', '▶️', none || !!info?.running),
      btn('bm:stop', 'إيقاف', '⏹️', none || !info?.running),
      btn('bm:restart', 'إعادة تشغيل', '🔄', none),
    ),
  );
  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      btn('bm:logs', 'السجل', '📜', none),
      btn('bm:token', 'التوكن', '🔑', none),
      btn('bm:status', 'الحالة', '🎭', none),
      btn('bm:statusall', 'حالة الكل', '🌐'),
      btn('bm:refresh', 'تحديث', '♻️'),
    ),
  );

  c.addTextDisplayComponents(text(`-# آخر تحديث <t:${Math.floor(Date.now() / 1000)}:R>`));

  return { components: [c], flags: MessageFlags.IsComponentsV2 };
}

module.exports = { buildPanel };
