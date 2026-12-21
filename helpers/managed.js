// مساعد يربط بوتك (discord.js) بلوحة الإدارة:
//   - يطبق الحالة المحفوظة عند التشغيل
//   - يستقبل تغيير الحالة (بث / لعب / ...) مباشرة بدون إعادة تشغيل
//
// الاستخدام داخل ملف البوت قبل client.login:
//   require('../helpers/managed')(client);

// نستخدم نسخة discord.js الخاصة بالبوت المستضاف إن وُجدت (مشاريع zip)
function loadDiscord() {
  try {
    return require(require.resolve('discord.js', { paths: [process.cwd()] }));
  } catch {
    return require('discord.js');
  }
}
const { Events, ActivityType } = loadDiscord();

const TYPES = {
  playing: ActivityType.Playing,
  streaming: ActivityType.Streaming,
  watching: ActivityType.Watching,
  listening: ActivityType.Listening,
  competing: ActivityType.Competing,
};
const STATUSES = ['online', 'idle', 'dnd', 'invisible'];

function apply(client, p) {
  if (!client.user || !p || !p.status) return; // لا نغيّر شيئاً إن لم تُضبط حالة من اللوحة
  const status = STATUSES.includes(p.status) ? p.status : 'online';
  const activities = [];
  if (p.activityType && p.name) {
    const a = { name: p.name, type: TYPES[p.activityType] ?? ActivityType.Playing };
    if (p.activityType === 'streaming' && p.url) a.url = p.url;
    activities.push(a);
  }
  client.user.setPresence({ status, activities });
}

module.exports = function managed(client) {
  if (client.__managedAttached) return; // لا نربط مرتين
  client.__managedAttached = true;
  let current = {};
  try {
    current = JSON.parse(process.env.BOT_PRESENCE || '{}');
  } catch {}

  client.once(Events.ClientReady, () => apply(client, current));

  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'presence') {
          current = msg;
          if (client.isReady()) apply(client, current);
        }
      } catch {}
    }
  });
};
