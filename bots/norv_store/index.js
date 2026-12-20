require('dotenv').config({ path: require('path').join(__dirname, 'norv') });
const { Client, GatewayIntentBits, Events, SlashCommandBuilder, ActivityType } = require('discord.js');
const admin = require('./src/admin');
const tickets = require('./src/tickets');
const orders = require('./src/orders');
const subs = require('./src/subs');
const hosting = require('./src/hosting');
const reviews = require('./src/reviews');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const routes = { tk: tickets.handle, od: orders.handle, sb: subs.handle, rv: reviews.handle };

client.once(Events.ClientReady, async () => {
  const cmds = [admin.data, reviews.data, new SlashCommandBuilder().setName('subscription').setDescription('التحكم باشتراكك')].map((c) => c.toJSON());
  if (process.env.GUILD_ID) await client.guilds.cache.get(process.env.GUILD_ID)?.commands.set(cmds);
  else await client.application.commands.set(cmds);
  client.user.setPresence({
    status: 'online',
    activities: [{ name: 'Norv Store', type: ActivityType.Streaming, url: process.env.STREAM_URL || 'https://www.twitch.tv/norvstore' }],
  });
  client.application.edit({ description: 'Norv Store' }).catch(() => {});
  hosting.startAll();
  subs.startScheduler(client);
  console.log(`Ready as ${client.user.tag}`);
});

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isChatInputCommand()) {
      if (i.commandName === 'admin') return await admin.run(i);
      if (i.commandName === 'rate') return await reviews.command(i);
      if (i.commandName === 'subscription') return await subs.command(i);
    } else if (i.isAutocomplete()) {
      return await admin.autocomplete(i);
    } else if (i.customId) {
      const [scope, ...args] = i.customId.split(':');
      return await routes[scope]?.(i, args);
    }
  } catch (err) {
    console.error(err);
    const msg = { content: 'صار خطأ غير متوقع، حاول مرة ثانية.', ephemeral: true };
    if (i.deferred || i.replied) i.followUp(msg).catch(() => {});
    else if (i.isRepliable?.()) i.reply(msg).catch(() => {});
  }
});

// نوقف بوتات العملاء المستضافة قبل الخروج حتى لا تبقى شغالة بدون أب (وتتكرر عند إعادة التشغيل)
const bye = () => { try { hosting.stopAll(); } catch {} process.exit(0); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
client.login(process.env.DISCORD_TOKEN);
