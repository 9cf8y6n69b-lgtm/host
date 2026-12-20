"""Noir Shine at Stars - نقطة تشغيل البوت.   python bot.py"""
from __future__ import annotations

import logging
import shutil
import time

import discord
from discord import app_commands
from discord.ext import commands, tasks

import config
from database import Store

log = logging.getLogger("noir")

EXTENSIONS = ("cogs.avatar", "cogs.automation", "cogs.admin")
EMOJI_PREFIX = "noir_"


class NoirBot(commands.Bot):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.message_content = True  # لازم لقراءة مرفقات الرسائل (فعّله من Developer Portal)
        super().__init__(
            command_prefix=commands.when_mentioned,
            intents=intents,
            help_command=None,
            allowed_mentions=discord.AllowedMentions.none(),
        )
        self.store = Store(config.DB_PATH)
        self.e: dict[str, discord.Emoji] = {}  # إيموجياتنا المخصصة: trash, edit, download, send, ...
        self.tree.error(self.on_tree_error)

    # ------------------------------------------------------------- helpers
    def emoji(self, name: str) -> str:
        e = self.e.get(name)
        return str(e) if e else ""

    async def sync_emojis(self) -> None:
        """يرفع إيموجيات assets/emojis كإيموجيات للتطبيق (مرة وحدة) ويحملها."""
        try:
            existing = {e.name: e for e in await self.fetch_application_emojis()}
        except (discord.HTTPException, AttributeError) as exc:
            log.warning("ما قدرت أجيب إيموجيات التطبيق (تأكد أن discord.py >= 2.5): %s", exc)
            return
        for path in sorted(config.EMOJI_DIR.glob("*.png")):
            name = EMOJI_PREFIX + path.stem
            if name in existing:
                continue
            try:
                existing[name] = await self.create_application_emoji(name=name, image=path.read_bytes())
                log.info("تم رفع الإيموجي %s", name)
            except discord.HTTPException as exc:
                log.warning("فشل رفع الإيموجي %s: %s", name, exc)
        self.e = {n[len(EMOJI_PREFIX):]: em for n, em in existing.items() if n.startswith(EMOJI_PREFIX)}

    async def apply_status(self) -> None:
        kind = await self.store.get_setting("status_type", config.DEFAULT_STATUS_TYPE)
        text = await self.store.get_setting("status_text", config.DEFAULT_STATUS_TEXT)
        url = await self.store.get_setting("status_url", config.DEFAULT_STREAM_URL)
        AT = discord.ActivityType
        if kind == "streaming" and url:
            activity = discord.Streaming(name=text, url=url)
        elif kind == "listening":
            activity = discord.Activity(type=AT.listening, name=text)
        elif kind == "watching":
            activity = discord.Activity(type=AT.watching, name=text)
        elif kind == "competing":
            activity = discord.Activity(type=AT.competing, name=text)
        else:
            activity = discord.Game(name=text)
        await self.change_presence(activity=activity)

    async def send_line(self, channel) -> None:
        """يرسل صورة الخط التلقائي في الروم (لو السيرفر عنده خط)."""
        guild = getattr(channel, "guild", None)
        if guild is None:
            return
        filename = self.store.guild(guild.id).get("line_file")
        if not filename:
            return
        path = config.LINES_DIR / filename
        if not path.is_file():
            return
        try:
            await channel.send(file=discord.File(path, filename=filename))
        except discord.HTTPException as exc:
            log.warning("فشل إرسال الخط في %s: %s", channel.id, exc)

    async def log_event(self, guild: discord.Guild, title: str, description: str) -> None:
        channel_id = self.store.guild(guild.id).get("log_channel")
        channel = guild.get_channel(channel_id) if channel_id else None
        if channel is None:
            return
        embed = discord.Embed(title=title, description=description, color=0x2B2D31,
                              timestamp=discord.utils.utcnow())
        try:
            await channel.send(embed=embed)
        except discord.HTTPException:
            pass

    # ----------------------------------------------------------- lifecycle
    async def setup_hook(self) -> None:
        config.ensure_dirs()
        await self.store.start()
        await self.sync_emojis()
        for ext in EXTENSIONS:
            await self.load_extension(ext)

        from cogs.avatar import ResultView  # الأزرار الدائمة (تشتغل حتى بعد إعادة التشغيل)
        self.add_view(ResultView(self))

        if config.DEV_GUILD_ID:
            guild = discord.Object(id=config.DEV_GUILD_ID)
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
        else:
            await self.tree.sync()
        self.cleanup_loop.start()

    async def on_ready(self) -> None:
        await self.apply_status()
        log.info("جاهز: %s (%s)", self.user, self.user.id if self.user else "?")

    async def close(self) -> None:
        await self.store.close()
        await super().close()

    @tasks.loop(hours=6)
    async def cleanup_loop(self) -> None:
        """يحذف الصور الأصلية القديمة حسب SESSION_DAYS."""
        cutoff = time.time() - config.SESSION_DAYS * 86400
        for mid in await self.store.expired_sessions(cutoff):
            shutil.rmtree(config.SESSIONS_DIR / str(mid), ignore_errors=True)
            await self.store.delete_session(mid)

    # ------------------------------------------------------ error handling
    async def on_tree_error(self, interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
        if isinstance(error, (app_commands.MissingPermissions, app_commands.CheckFailure)):
            text = "ليس لديك صلاحية استخدام هذا الأمر."
        else:
            log.exception("خطأ في أمر", exc_info=error)
            text = "صار خطأ غير متوقع، جرب مرة ثانية."
        msg = f"{self.emoji('warning')} {text}"
        try:
            if interaction.response.is_done():
                await interaction.followup.send(msg, ephemeral=True)
            else:
                await interaction.response.send_message(msg, ephemeral=True)
        except discord.HTTPException:
            pass


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if not config.TOKEN:
        raise SystemExit("حط توكن البوت في ملف .env بهذا الشكل:  DISCORD_TOKEN=xxxxx")
    NoirBot().run(config.TOKEN, log_handler=None)


if __name__ == "__main__":
    main()
