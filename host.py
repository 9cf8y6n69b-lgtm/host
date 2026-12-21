"""بوت الاستضافة:  python host.py"""
from __future__ import annotations

import asyncio
import logging
import os
import sys
import tempfile
from pathlib import Path

import aiohttp
import discord
from aiohttp import web
from discord import app_commands
from discord.ext import commands
from dotenv import load_dotenv

from manager import Manager

load_dotenv(Path(__file__).resolve().parent / "host.env")
OWNERS = {int(x) for x in os.getenv("OWNER_IDS", "").replace(",", " ").split() if x.isdigit()}
m = Manager()


async def allowed(i: discord.Interaction) -> bool:
    if i.user.id in OWNERS:
        return True
    await i.response.send_message("هذا للمالك فقط.", ephemeral=True)
    return False


class TokenModal(discord.ui.Modal, title="تفعيل البوت"):
    token = discord.ui.TextInput(label="توكن البوت", max_length=100)
    guild = discord.ui.TextInput(label="آيدي السيرفر", max_length=20)

    def __init__(self, section: str) -> None:
        super().__init__()
        self.section = section

    async def on_submit(self, i: discord.Interaction) -> None:
        await i.response.defer(ephemeral=True, thinking=True)
        token, guild = self.token.value.strip(), self.guild.value.strip()
        if not guild.isdigit():
            return await i.followup.send("آيدي السيرفر أرقام فقط.", ephemeral=True)
        async with aiohttp.ClientSession(headers={"Authorization": f"Bot {token}"}) as s:
            async with s.get("https://discord.com/api/v10/users/@me") as r:
                if r.status != 200:
                    return await i.followup.send("التوكن غلط.", ephemeral=True)
                me = await r.json()
        bot_id = me["id"]
        if bot_id == str(i.client.user.id):
            return await i.followup.send("لا تحط توكن بوت الاستضافة نفسه.", ephemeral=True)
        try:
            bot = m.create_bot(bot_id, self.section, token, int(guild), i.user.id)
            proc = m.start(bot_id)
        except ValueError as e:
            return await i.followup.send(str(e), ephemeral=True)
        await asyncio.sleep(8)
        if proc.poll() is not None:
            m.remove(bot_id)
            return await i.followup.send(f"البوت طفى. شوف السجل: data/bots/{bot_id}/bot.log", ephemeral=True)
        invite = f"https://discord.com/oauth2/authorize?client_id={bot_id}&scope=bot+applications.commands&permissions=8"
        await i.followup.send(f"اشتغل {me['username']} على البورت {bot['port']}\n{invite}", ephemeral=True)


class ActivateView(discord.ui.View):
    def __init__(self, section: str) -> None:
        super().__init__(timeout=300)
        self.section = section

    @discord.ui.button(label="فعّل البوت", style=discord.ButtonStyle.success)
    async def activate(self, i: discord.Interaction, _: discord.ui.Button) -> None:
        await i.response.send_modal(TokenModal(self.section))


class SectionSelect(discord.ui.Select):
    def __init__(self) -> None:
        options = [discord.SelectOption(label=s) for s in m.state["sections"]]
        super().__init__(placeholder="اختر القسم", options=options)

    async def callback(self, i: discord.Interaction) -> None:
        if await allowed(i):
            await i.response.send_message(f"القسم: {self.values[0]}", view=ActivateView(self.values[0]), ephemeral=True)


async def section_names(i: discord.Interaction, current: str):
    return [app_commands.Choice(name=s, value=s) for s in m.state["sections"] if current in s][:25]


class Host(commands.Bot):
    web_runner = None

    async def start_web(self) -> None:
        # Render يطلب بورت مفتوح في Web Service
        async def status(_request):
            return web.Response(text="ok")

        app = web.Application()
        app.router.add_get("/", status)
        self.web_runner = web.AppRunner(app)
        await self.web_runner.setup()
        port = int(os.getenv("PORT") or 10000)
        await web.TCPSite(self.web_runner, "0.0.0.0", port).start()
        logging.getLogger("discord.host").info("البورت شغال: %s", port)

    async def setup_hook(self) -> None:
        await self.start_web()
        await self.tree.sync()
        for bot_id in m.state["bots"]:  # يعيد تشغيل البوتات بعد إعادة التشغيل
            try:
                m.start(bot_id)
            except Exception:
                logging.exception("ما اشتغل %s", bot_id)

    async def close(self) -> None:
        for bot_id in list(m.procs):
            m.stop(bot_id)
        if self.web_runner:
            await self.web_runner.cleanup()
        await super().close()


client = Host(command_prefix=commands.when_mentioned, intents=discord.Intents.default(), help_command=None)


@client.tree.command(name="قسم", description="إنشاء قسم")
async def new_section(i: discord.Interaction, الاسم: str):
    if not await allowed(i):
        return
    try:
        m.add_section(الاسم)
    except ValueError as e:
        return await i.response.send_message(str(e), ephemeral=True)
    await i.response.send_message("تم إنشاء القسم.", ephemeral=True)


@client.tree.command(name="ملف", description="رفع ملف البوت (zip) للقسم")
@app_commands.autocomplete(القسم=section_names)
async def upload(i: discord.Interaction, القسم: str, الملف: discord.Attachment):
    if not await allowed(i):
        return
    await i.response.defer(ephemeral=True, thinking=True)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "upload.zip"
        await الملف.save(path)
        try:
            folder = m.add_file(القسم, path)
        except ValueError as e:
            return await i.followup.send(str(e), ephemeral=True)
    req = folder / "requirements.txt"
    if req.is_file():
        p = await asyncio.create_subprocess_exec(sys.executable, "-m", "pip", "install", "-r", str(req))
        if await p.wait() != 0:
            return await i.followup.send("انرفع الملف، لكن تثبيت المكتبات فشل.", ephemeral=True)
    await i.followup.send("تم رفع الملف.", ephemeral=True)


@client.tree.command(name="لوحة", description="لوحة تفعيل البوتات")
async def panel(i: discord.Interaction):
    if not await allowed(i):
        return
    if not m.state["sections"]:
        return await i.response.send_message("سو قسم أول بأمر /قسم", ephemeral=True)
    view = discord.ui.View(timeout=None)
    view.add_item(SectionSelect())
    await i.response.send_message("اختر القسم:", view=view, ephemeral=True)


@client.tree.command(name="ايقاف", description="إيقاف بوت وحذفه من التشغيل")
async def stop_bot(i: discord.Interaction, ايدي_البوت: str):
    if not await allowed(i):
        return
    if ايدي_البوت not in m.state["bots"]:
        return await i.response.send_message("ما لقيته.", ephemeral=True)
    await i.response.defer(ephemeral=True)
    m.remove(ايدي_البوت)
    await i.followup.send("تم الإيقاف.", ephemeral=True)


if __name__ == "__main__":
    token = os.getenv("HOST_TOKEN", "").strip()
    if not token or not OWNERS:
        raise SystemExit("عبّي HOST_TOKEN و OWNER_IDS في host.env")
    client.run(token)
