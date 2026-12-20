"""الرياكشن التلقائي والخط التلقائي للرسائل العادية."""
from __future__ import annotations

import logging

import discord
from discord.ext import commands

from utils import message_has_image, parse_emoji

log = logging.getLogger("noir.automation")


class Automation(commands.Cog):
    def __init__(self, bot) -> None:
        self.bot = bot

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message) -> None:
        if message.guild is None or message.author.bot:
            return
        store = self.bot.store
        reacts = store.react.get(message.channel.id)
        line = store.line.get(message.channel.id)
        line_on_all = bool(line and line["mode"] == "all")
        if not reacts and not line_on_all:
            return

        # الرتب المستثناة ما يتأثرون بالرياكشن ولا بالخط
        ignored = set(store.guild(message.guild.id)["ignored_roles"])
        if ignored and any(r.id in ignored for r in getattr(message.author, "roles", [])):
            return

        has_image = message_has_image(message)
        has_text = bool(message.content.strip())
        for r in reacts or []:
            target = r["target"]
            if target == "images" and not has_image:
                continue
            if target == "messages" and not has_text:
                continue
            try:
                await message.add_reaction(parse_emoji(r["emoji"]))
            except discord.HTTPException as exc:
                log.warning("فشل الرياكشن %s في %s: %s", r["emoji"], message.channel.id, exc)

        # وضع "الكل": الخط بعد أي رسالة أو صورة. وضع "bot": الخط فقط بعد رسالة البوت (في cogs/avatar.py)
        if line_on_all:
            await self.bot.send_line(message.channel)


async def setup(bot) -> None:
    await bot.add_cog(Automation(bot))
