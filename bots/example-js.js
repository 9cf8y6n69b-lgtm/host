// مثال بوت جافا سكربت — يعمل بأمر /ping ولا يحتاج Intents خاصة
const { Client, GatewayIntentBits, Events } = require('discord.js');

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('BOT_TOKEN غير مضبوط. اضغط زر "التوكن" في اللوحة.');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// يربط البوت بلوحة الإدارة (الحالة والبث)
require('../helpers/managed')(client);

client.once(Events.ClientReady, async (c) => {
  console.log(`logged in as ${c.user.tag}`);
  const guild = c.guilds.cache.get(process.env.GUILD_ID);
  if (guild) await guild.commands.create({ name: 'ping', description: 'اختبار البوت' });
});

client.on(Events.InteractionCreate, async (i) => {
  if (i.isChatInputCommand() && i.commandName === 'ping') {
    await i.reply(`🏓 pong — ${client.ws.ping}ms`);
  }
});

client.login(token);
