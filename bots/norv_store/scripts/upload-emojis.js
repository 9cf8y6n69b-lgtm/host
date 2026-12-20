// بديل للأمر: node scripts/upload-emojis.js (أو استخدم /admin emojis أو !ايموجيات داخل ديسكورد)
require('dotenv').config({ path: require('path').join(__dirname, '..', 'norv') });
const { Client, GatewayIntentBits } = require('discord.js');
const E = require('../src/emojis');
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once('ready', async () => {
  const guild = await client.guilds.fetch(process.env.GUILD_ID);
  console.log(E.summary(await E.install(client, guild)));
  process.exit(0);
});
client.login(process.env.DISCORD_TOKEN);
