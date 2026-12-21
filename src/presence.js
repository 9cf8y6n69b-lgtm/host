const cfg = require('./config');

const norm = (s) => (s || '').trim().toLowerCase().replace(/[أإآ]/g, 'ا');

const STATUS = {
  online: 'online', 'اونلاين': 'online', 'متصل': 'online',
  idle: 'idle', 'خامل': 'idle',
  dnd: 'dnd', 'مشغول': 'dnd',
  invisible: 'invisible', 'مخفي': 'invisible', 'اوفلاين': 'invisible',
};

const TYPES = {
  playing: 'playing', 'لعب': 'playing', 'يلعب': 'playing',
  streaming: 'streaming', 'بث': 'streaming', 'ستريم': 'streaming',
  watching: 'watching', 'مشاهدة': 'watching', 'يشاهد': 'watching',
  listening: 'listening', 'استماع': 'listening', 'يستمع': 'listening',
  competing: 'competing', 'منافسة': 'competing', 'ينافس': 'competing',
};

/**
 * يحوّل مدخلات النافذة إلى كائن حالة يفهمه البوت المستضاف.
 * يرجع { presence, notes } أو يرمي خطأ برسالة عربية.
 */
function parsePresence(raw) {
  const statusKey = norm(raw.status);
  const status = statusKey ? STATUS[statusKey] : 'online';
  if (!status) throw new Error('حالة غير معروفة. استخدم: online / idle / dnd / invisible');

  const typeKey = norm(raw.type);
  const name = (raw.text || '').trim();
  const url = (raw.url || '').trim();

  let activityType = null;
  if (typeKey) {
    activityType = TYPES[typeKey];
    if (!activityType) {
      throw new Error('نوع النشاط غير معروف. استخدم: لعب / بث / مشاهدة / استماع / منافسة');
    }
  } else if (name) {
    activityType = 'playing';
  }
  if (activityType && !name) throw new Error('اكتب نص النشاط.');

  const presence = { status };
  const notes = [];

  if (activityType) {
    presence.activityType = activityType;
    presence.name = name.slice(0, 128);

    if (activityType === 'streaming') {
      if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Error('رابط البث غير صالح.');
      const finalUrl = url || cfg.defaultStreamUrl;
      if (finalUrl) {
        presence.url = finalUrl;
        if (!/(twitch\.tv|youtube\.com|youtu\.be)/i.test(finalUrl)) {
          notes.push('ℹ️ ديسكورد يعرض شارة البث فقط لروابط Twitch أو YouTube.');
        }
      } else {
        notes.push(
          'ℹ️ بدون رابط: ديسكورد لا يعرض شارة البث البنفسجية، وغالباً يظهر النشاط كحالة عادية. ' +
            'للحصول على شارة البث ضع رابط Twitch أو YouTube (لا يشترط أن يكون البث شغّالاً فعلاً).',
        );
      }
    }
  }

  return { presence, notes };
}

function describePresence(p) {
  if (!p || !p.status) return 'غير مضبوطة';
  const s =
    { online: '🟢 أونلاين', idle: '🌙 خامل', dnd: '⛔ مشغول', invisible: '⚪ مخفي' }[p.status] ||
    p.status;
  if (!p.activityType || !p.name) return s;
  const t = {
    playing: 'يلعب',
    streaming: 'بث',
    watching: 'يشاهد',
    listening: 'يستمع إلى',
    competing: 'ينافس في',
  }[p.activityType];
  return `${s} • ${t} ${p.name}`;
}

module.exports = { parsePresence, describePresence };
