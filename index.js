const path = require('path');
const fs = require('fs');
const {
  Client,
  GatewayIntentBits,
  Events,
  MessageFlags,
  ApplicationCommandOptionType,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require('discord.js');

const cfg = require('./src/config');
const manager = require('./src/manager');
const { buildPanel } = require('./src/panel');
const { parsePresence } = require('./src/presence');

const EPHEMERAL = MessageFlags.Ephemeral;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const selection = new Map(); // messageId -> ملف محدد
const modalTarget = new Map(); // userId -> ملف (أو '*' للكل)

const commands = [
  {
    name: 'panel',
    description: 'إرسال لوحة التحكم بالبوتات',
    defaultMemberPermissions: PermissionFlagsBits.Administrator,
  },
  {
    name: 'upload',
    description: 'رفع ملف بوت (js أو py) إلى مجلد bots',
    defaultMemberPermissions: PermissionFlagsBits.Administrator,
    options: [
      {
        type: ApplicationCommandOptionType.Attachment,
        name: 'file',
        description: 'ملف البوت',
        required: true,
      },
    ],
  },
];

function allowed(i) {
  if (cfg.owners.length) return cfg.owners.includes(i.user.id);
  return i.guild?.ownerId === i.user.id;
}

// ───────────── النوافذ (Modals) ─────────────
const input = (id, label, style, { required = false, placeholder, value, max } = {}) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
  if (placeholder) t.setPlaceholder(placeholder);
  if (value) t.setValue(value);
  if (max) t.setMaxLength(max);
  return new ActionRowBuilder().addComponents(t);
};

function tokenModal() {
  return new ModalBuilder()
    .setCustomId('bm:m:token')
    .setTitle('ضبط توكن البوت')
    .addComponents(
      input('token', 'التوكن (فارغ = حذف)', TextInputStyle.Short, { max: 200 }),
    );
}

function statusModal(p) {
  return new ModalBuilder()
    .setCustomId('bm:m:status')
    .setTitle('تغيير حالة البوت')
    .addComponents(
      input('status', 'الحالة: online / idle / dnd / invisible', TextInputStyle.Short, {
        placeholder: 'online',
        value: p?.status,
        max: 20,
      }),
      input('type', 'نوع النشاط (لعب / بث / مشاهدة / استماع)', TextInputStyle.Short, {
        placeholder: 'playing · streaming · watching · listening · competing',
        value: p?.activityType,
        max: 20,
      }),
      input('text', 'نص النشاط', TextInputStyle.Short, { value: p?.name, max: 128 }),
      input('url', 'رابط البث (اختياري)', TextInputStyle.Short, {
        placeholder: 'https://twitch.tv/... أو رابط يوتيوب',
        value: p?.url,
        max: 200,
      }),
    );
}

// ───────────── منفذ الإجراءات ─────────────
async function action(i, file, fn) {
  await i.deferUpdate();
  let note = null;
  try {
    const r = await fn();
    note = r?.warning || null;
    await sleep(1200); // لنعرف إن انهار البوت فور التشغيل
  } catch (e) {
    note = `❌ ${e.message}`;
  }
  await i.editReply(buildPanel(file));
  if (note) await i.followUp({ content: note, flags: EPHEMERAL });
}

async function handleButton(i) {
  const id = i.customId;
  const sel = selection.get(i.message.id) || null;

  if (id === 'bm:refresh') return i.update(buildPanel(sel));
  if (id === 'bm:statusall') {
    modalTarget.set(i.user.id, '*');
    return i.showModal(statusModal(null));
  }
  if (!sel) {
    return i.reply({ content: 'اختر ملفاً من القائمة أولاً.', flags: EPHEMERAL });
  }

  switch (id) {
    case 'bm:start':
      return action(i, sel, () => manager.start(sel));
    case 'bm:stop':
      return action(i, sel, () => manager.stop(sel));
    case 'bm:restart':
      return action(i, sel, () => manager.restart(sel));
    case 'bm:logs': {
      const lines = manager.getLogs(sel).slice(-30).join('\n').replace(/```/g, "'''");
      const body = lines ? lines.slice(-1800) : '(لا يوجد سجل بعد)';
      return i.reply({ content: `📜 سجل \`${sel}\`\n\`\`\`\n${body}\n\`\`\``, flags: EPHEMERAL });
    }
    case 'bm:token':
      modalTarget.set(i.user.id, sel);
      return i.showModal(tokenModal());
    case 'bm:status':
      modalTarget.set(i.user.id, sel);
      return i.showModal(statusModal(manager.info(sel).presence));
  }
}

async function finish(i, sel, content) {
  if (i.isFromMessage()) {
    await i.update(buildPanel(sel));
    return i.followUp({ content, flags: EPHEMERAL });
  }
  return i.reply({ content, flags: EPHEMERAL });
}

async function handleModal(i) {
  const target = modalTarget.get(i.user.id);
  if (!target) {
    return i.reply({ content: 'انتهت صلاحية النافذة، أعد المحاولة.', flags: EPHEMERAL });
  }
  const sel = (i.message && selection.get(i.message.id)) || null;

  if (i.customId === 'bm:m:token') {
    const token = i.fields.getTextInputValue('token').trim();
    if (/\s/.test(token)) {
      return i.reply({ content: '❌ التوكن لا يحتوي مسافات.', flags: EPHEMERAL });
    }
    manager.setToken(target, token);
    const hint = manager.isRunning(target) ? ' أعد تشغيل البوت ليستخدمه.' : '';
    return finish(
      i,
      sel,
      token ? `✅ تم حفظ التوكن لـ \`${target}\`.${hint}` : `🗑️ تم حذف توكن \`${target}\`.${hint}`,
    );
  }

  if (i.customId === 'bm:m:status') {
    let parsed;
    try {
      parsed = parsePresence({
        status: i.fields.getTextInputValue('status'),
        type: i.fields.getTextInputValue('type'),
        text: i.fields.getTextInputValue('text'),
        url: i.fields.getTextInputValue('url'),
      });
    } catch (e) {
      return i.reply({ content: `❌ ${e.message}`, flags: EPHEMERAL });
    }

    const files = target === '*' ? manager.listFiles() : [target];
    let live = 0;
    for (const f of files) if (manager.setPresence(f, parsed.presence)) live++;

    const where = target === '*' ? `لـ ${files.length} ملف` : `لـ \`${target}\``;
    const applied = live
      ? `طُبّقت فوراً على ${live} بوت شغّال`
      : 'ستُطبّق عند التشغيل';
    return finish(i, sel, [`✅ تم حفظ الحالة ${where} — ${applied}.`, ...parsed.notes].join('\n'));
  }
}

async function handleUpload(i) {
  await i.deferReply({ flags: EPHEMERAL });
  const att = i.options.getAttachment('file');
  const ext = path.extname(att.name).toLowerCase();

  if (!['.js', '.mjs', '.cjs', '.py'].includes(ext)) {
    return i.editReply('❌ الصيغ المدعومة: `.js` و `.py`');
  }
  if (att.size > 1_000_000) return i.editReply('❌ الملف أكبر من 1MB.');

  const safe = path.basename(att.name).replace(/[^\w.\-]/g, '_');
  if (safe.length > 100) return i.editReply('❌ اسم الملف طويل.');
  if (manager.isRunning(safe)) return i.editReply('❌ أوقف البوت أولاً قبل استبدال ملفه.');

  const dest = path.join(cfg.botsDir, safe);
  if (path.dirname(dest) !== cfg.botsDir) return i.editReply('❌ اسم ملف غير صالح.');

  const res = await fetch(att.url);
  if (!res.ok) return i.editReply('❌ تعذر تحميل الملف من ديسكورد.');
  const existed = fs.existsSync(dest);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));

  return i.editReply(`✅ ${existed ? 'تم استبدال' : 'تم رفع'} \`${safe}\` — استخدم \`/panel\` لتشغيله.`);
}

// ───────────── الأحداث ─────────────
client.once(Events.ClientReady, async (c) => {
  console.log(`✅ بوت الإدارة جاهز: ${c.user.tag}`);
  manager.init();

  const guild = await c.guilds.fetch(cfg.guildId).catch(() => null);
  if (!guild) {
    console.error('❌ البوت غير موجود في السيرفر المحدد. تأكد من GUILD_ID وأن البوت مدعو.');
    return;
  }
  await guild.commands.set(commands);
  console.log(`✅ تم تسجيل الأوامر في: ${guild.name}`);
});

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.guildId !== cfg.guildId) return;
    if (!allowed(i)) {
      return void (await i.reply({ content: '⛔ هذه اللوحة للمالك فقط.', flags: EPHEMERAL }));
    }

    if (i.isChatInputCommand()) {
      if (i.commandName === 'panel') return void (await i.reply(buildPanel(null)));
      if (i.commandName === 'upload') return void (await handleUpload(i));
    } else if (i.isStringSelectMenu() && i.customId === 'bm:select') {
      selection.set(i.message.id, i.values[0]);
      return void (await i.update(buildPanel(i.values[0])));
    } else if (i.isButton() && i.customId.startsWith('bm:')) {
      return void (await handleButton(i));
    } else if (i.isModalSubmit() && i.customId.startsWith('bm:m:')) {
      return void (await handleModal(i));
    }
  } catch (err) {
    console.error(err);
    const payload = { content: `❌ حدث خطأ: ${err.message}`.slice(0, 1900), flags: EPHEMERAL };
    try {
      if (i.deferred || i.replied) await i.followUp(payload);
      else await i.reply(payload);
    } catch {}
  }
});

async function exit() {
  console.log('⏹️  إيقاف المدير وإغلاق البوتات...');
  await manager.shutdown();
  await client.destroy();
  process.exit(0);
}
process.on('SIGINT', exit);
process.on('SIGTERM', exit);
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));

client.login(cfg.token);
