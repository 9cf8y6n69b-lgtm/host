// يُحمَّل تلقائياً عبر `node -r` من مدير البوتات.
// يربط أي Client من discord.js بلوحة الحالة عند login، بدون تعديل كود البوت.
try {
  const djPath = require.resolve('discord.js', { paths: [process.cwd()] });
  const { Client } = require(djPath);
  const managed = require('./managed');
  const origLogin = Client.prototype.login;
  Client.prototype.login = function (...args) {
    try {
      managed(this);
    } catch (e) {
      console.error('[managed]', e.message);
    }
    return origLogin.apply(this, args);
  };
} catch {
  // discord.js غير مثبّت بعد، أو البوت لا يستخدمه: لا شيء نفعله
}
