# مثال بوت بايثون (discord.py) — يعمل بأمر /ping ولا يحتاج Intents خاصة
# التثبيت على الاستضافة:  pip install -U discord.py
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "helpers"))

import discord
from discord import app_commands

import managed  # يربط البوت بلوحة الإدارة (الحالة والبث)

TOKEN = os.environ.get("BOT_TOKEN")
GUILD_ID = os.environ.get("GUILD_ID")

if not TOKEN:
    print('BOT_TOKEN غير مضبوط. اضغط زر "التوكن" في اللوحة.')
    sys.exit(1)

bot = discord.Client(intents=discord.Intents.default())
tree = app_commands.CommandTree(bot)


@tree.command(name="ping", description="اختبار البوت")
async def ping(interaction: discord.Interaction):
    await interaction.response.send_message(f"🏓 pong — {round(bot.latency * 1000)}ms")


@bot.event
async def on_ready():
    if GUILD_ID:
        guild = discord.Object(id=int(GUILD_ID))
        tree.copy_global_to(guild=guild)
        await tree.sync(guild=guild)
    print(f"logged in as {bot.user}")


managed.attach(bot)
bot.run(TOKEN)
