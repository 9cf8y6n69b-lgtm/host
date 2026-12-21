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
const { extractZip } = require('./src/zip');
const { detectEntry } = require('./src/project');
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
    description: 'رفع بوت (zip أو js أو py) وتشغيله',
    defaultMemberPermissions: PermissionFlagsBits.Administrator,
    options: [
      {
        type: ApplicationCommandOptionType.Attachment,
        name: 'file',
        description: 'ملف zip للمشروع، أو ملف js / py',
        required: true,
      },
      {
        type: ApplicationCommandOptionType.Boolean,
        name: 'start',
        description: 'تشغيل البوت بعد الرفع (الافتراضي: نعم)',
        required: false,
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
      return action(i, sel, async () => {
        await manager.ensureDeps(sel);
        return manager.start(sel);
      });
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

const uploading = new Set();
const ZIP_MAX = 25 * 1024 * 1024;

async function download(att) {
  const res = await fetch(att.url);
  if (!res.ok) throw new Error('تعذر تحميل الملف من ديسكورد.');
  return Buffer.from(await res.arrayBuffer());
}

/** يوقف البوت إن كان شغّالاً (للاستبدال) ويرجع هل كان شغّالاً */
async function stopIfRunning(name) {
  if (!manager.isRunning(name)) return false;
  await manager.stop(name, true);
  return true;
}

async function startAndReport(name, lines) {
  try {
    const r = manager.start(name);
    await sleep(1500); // لنعرف إن انهار فور التشغيل
    if (manager.isRunning(name)) lines.push('▶️ البوت **شغّال** الآن.');
    else lines.push('⚠️ البوت توقف فور التشغيل — شوف زر **السجل** في `/panel`.');
    if (r?.warning) lines.push(r.warning);
  } catch (e) {
    lines.push(`❌ تعذر التشغيل: ${e.message}`);
  }
}

async function uploadZip(i, att, wantStart) {
  if (att.size > ZIP_MAX) return i.editReply('❌ ملف zip أكبر من 25MB.');

  const base = path.basename(att.name, path.extname(att.name));
  const name = base.replace(/[^\w.\-]/g, '_').replace(/^\.+/, '').slice(0, 60) || 'bot';
  const target = path.join(cfg.botsDir, name);
  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
    return i.editReply(`❌ يوجد ملف باسم \`${name}\` في مجلد bots، غيّر اسم الـ zip.`);
  }

  const buf = await download(att);
  const tmp = fs.mkdtempSync(path.join(cfg.dataDir, 'tmp-'));
  let count;
  let entry;
  try {
    ({ files: count } = extractZip(buf, tmp));
    if (!count) throw new Error('ملف zip فارغ.');
    entry = detectEntry(tmp);
    if (!entry) {
      const top = fs.readdirSync(tmp).slice(0, 10).map((f) => `\`${f}\``).join('، ');
      throw new Error(
        'لم أجد الملف الرئيسي للبوت. أحتاج مثلاً `index.js` أو `main.py` (أو `main` في package.json).' +
          (top ? `\nالموجود: ${top}` : ''),
      );
    }

    const wasRunning = await stopIfRunning(name);
    fs.mkdirSync(target, { recursive: true });
    // دمج فوق المجلد القديم: تبقى ملفات البيانات (قواعد بيانات، node_modules...) ولا تُحذف
    fs.cpSync(tmp, target, { recursive: true, force: true });

    await i.editReply('⏳ تم فك الضغط، جاري تثبيت المكتبات...');
    const steps = await manager.setup(name);

    const lines = [
      `✅ تم رفع \`${name}\` (${count} ملف)`,
      `📍 الملف الرئيسي: \`${entry.file}\` — ${entry.kind === 'python' ? 'Python' : 'Node.js'}`,
    ];
    if (steps.length) {
      for (const st of steps) {
        lines.push(`${st.ok ? '📦' : '❌'} ${st.label}: ${st.ok ? st.detail : `فشل (${st.detail}) — شوف السجل`}`);
      }
    } else {
      lines.push('📦 لا توجد مكتبات تحتاج تثبيت.');
    }

    if (wantStart || wasRunning) await startAndReport(name, lines);
    else lines.push('ℹ️ لم يُشغَّل (اختر `start: نعم` أو شغّله من `/panel`).');

    return i.editReply(lines.join('\n').slice(0, 1900));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function uploadSingle(i, att, wantStart) {
  const safe = path.basename(att.name).replace(/[^\w.\-]/g, '_');
  if (safe.length > 100) return i.editReply('❌ اسم الملف طويل.');
  if (att.size > 1_000_000) return i.editReply('❌ الملف أكبر من 1MB.');

  const dest = path.join(cfg.botsDir, safe);
  if (path.dirname(dest) !== cfg.botsDir) return i.editReply('❌ اسم ملف غير صالح.');

  const buf = await download(att);
  const existed = fs.existsSync(dest);
  const wasRunning = await stopIfRunning(safe);
  fs.writeFileSync(dest, buf);

  const lines = [`✅ ${existed ? 'تم استبدال' : 'تم رفع'} \`${safe}\``];
  if (wantStart || wasRunning) await startAndReport(safe, lines);
  else lines.push('ℹ️ لم يُشغَّل — شغّله من `/panel`.');
  return i.editReply(lines.join('\n').slice(0, 1900));
}

async function handleUpload(i) {
  await i.deferReply({ flags: EPHEMERAL });
  const att = i.options.getAttachment('file');
  const wantStart = i.options.getBoolean('start') ?? true;
  const ext = path.extname(att.name).toLowerCase();

  if (!['.zip', '.js', '.mjs', '.cjs', '.py'].includes(ext)) {
    return i.editReply('❌ الصيغ المدعومة: `.zip` و `.js` و `.py`');
  }

  const key = ext === '.zip' ? path.basename(att.name, ext) : att.name;
  if (uploading.has(key)) return i.editReply('⏳ هذا الملف قيد المعالجة، انتظر.');
  uploading.add(key);
  try {
    return await (ext === '.zip' ? uploadZip(i, att, wantStart) : uploadSingle(i, att, wantStart));
  } catch (e) {
    return i.editReply(`❌ ${e.message}`.slice(0, 1900));
  } finally {
    uploading.delete(key);
  }
}

// ───────────── الأحداث ─────────────
client.once(Events.ClientReady, async (c) => {
  console.log(`✅ بوت الإدارة جاهز: ${c.user.tag}`);
  manager.init().catch((e) => console.error('init:', e));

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

// استضافات مثل Render (Web Service) تطلب منفذاً مفتوحاً وإلا توقف الخدمة.
// يشتغل فقط إذا كان متغير PORT موجوداً، وأيضاً مفيد لمواقع المراقبة (UptimeRobot).
if (process.env.PORT) {
  require('http')
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bot manager is running');
    })
    .listen(Number(process.env.PORT), '0.0.0.0', () =>
      console.log(`🌐 health server on port ${process.env.PORT}`),
    );
}

client.login(cfg.token);
