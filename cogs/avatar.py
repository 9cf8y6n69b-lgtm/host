"""نظام الافتار والبنر: استقبال الصور، التركيب، الأزرار (تنزيل / تعديل / حذف)."""
from __future__ import annotations

import asyncio
import io
import logging
import shutil
import time
from dataclasses import dataclass
from pathlib import Path

import discord
from discord.ext import commands

import config
import imaging
from utils import (MSG_NO_PERM, MSG_STAFF_ONLY, delete_later, is_image_attachment,
                   is_staff, safe_ext, safe_name)

log = logging.getLogger("noir.avatar")

# اسم الزر -> اسم الإيموجي المخصص، وتسمية احتياطية لو الإيموجي ما انرفع
BUTTONS = {
    "download": ("download", "تنزيل"),
    "edit": ("edit", "تعديل"),
    "delete": ("trash", "حذف"),
}


@dataclass
class Pending:
    attachment: discord.Attachment
    message: discord.Message
    time: float


# --------------------------------------------------------------------------- #
# الأزرار الدائمة تحت صورة الافتار والبنر (كلها رمادية)
# --------------------------------------------------------------------------- #
class ActionButton(discord.ui.Button):
    def __init__(self, bot, action: str) -> None:
        emoji_name, fallback = BUTTONS[action]
        emoji = bot.e.get(emoji_name)
        super().__init__(style=discord.ButtonStyle.secondary, emoji=emoji,
                         label=None if emoji else fallback, custom_id=f"noir:{action}")
        self.bot = bot
        self.action = action

    async def callback(self, interaction: discord.Interaction) -> None:
        cog = self.bot.get_cog("AvatarCog")
        if cog is not None:
            await getattr(cog, f"on_{self.action}")(interaction)


class ResultView(discord.ui.View):
    def __init__(self, bot) -> None:
        super().__init__(timeout=None)
        for action in ("download", "edit", "delete"):
            self.add_item(ActionButton(bot, action))


class SendDMView(discord.ui.View):
    """زر إرسال الصور الأصلية بالخاص (يظهر في الرسالة المخفية)."""

    def __init__(self, bot, files: list[tuple[Path, str]]) -> None:
        super().__init__(timeout=config.EPHEMERAL_TTL)
        self.bot = bot
        self.files = files
        emoji = bot.e.get("send")
        button = discord.ui.Button(style=discord.ButtonStyle.secondary, emoji=emoji,
                                   label=None if emoji else "إرسال بالخاص")
        button.callback = self.send_dm
        self.add_item(button)

    async def send_dm(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True)
        bot = self.bot
        files = [discord.File(p, filename=n) for p, n in self.files if p.is_file()]
        try:
            await interaction.user.send(content=f"{bot.emoji('camera')} صورك الأصلية:", files=files)
        except discord.HTTPException:
            msg = await interaction.followup.send(
                f"{bot.emoji('warning')} ما قدرت أرسل لك بالخاص. افتح رسائلك الخاصة من إعدادات الخصوصية وجرب مرة ثانية.",
                ephemeral=True, wait=True)
            asyncio.create_task(delete_later(msg, 15))
            return
        msg = await interaction.followup.send(
            f"{bot.emoji('success')} تم إرسال الصور إلى خاصك بنجاح!", ephemeral=True, wait=True)
        asyncio.create_task(delete_later(msg, 15))


# --------------------------------------------------------------------------- #
class AvatarCog(commands.Cog):
    def __init__(self, bot) -> None:
        self.bot = bot
        self.pending: dict[tuple[int, int, int], Pending] = {}
        self.cooldowns: dict[int, float] = {}
        self.sem = asyncio.Semaphore(2)          # معالجتين صور بنفس الوقت كحد أقصى
        self.busy: set[int] = set()
        self.edit_locks: set[int] = set()
        self._tasks: set[asyncio.Task] = set()

    def spawn(self, coro) -> None:
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ------------------------------------------------------------ استقبال الصور
    @commands.Cog.listener()
    async def on_message(self, message: discord.Message) -> None:
        if message.guild is None or message.author.bot:
            return
        cfg = self.bot.store.avatar.get(message.channel.id)
        if cfg is None:
            return
        images = [a for a in message.attachments if is_image_attachment(a)]
        if not images:
            return

        now = time.time()
        if len(self.pending) > 50:
            self.pending = {k: v for k, v in self.pending.items() if now - v.time <= config.PENDING_SECONDS}
        key = (message.guild.id, message.channel.id, message.author.id)

        if len(images) >= 2:
            self.pending.pop(key, None)
            first, second, origins = images[0], images[1], [message]
        else:
            waiting = self.pending.pop(key, None)
            if waiting and now - waiting.time <= config.PENDING_SECONDS:
                first, second, origins = waiting.attachment, images[0], [waiting.message, message]
            else:
                self.pending[key] = Pending(images[0], message, now)  # ننتظر الصورة الثانية
                return

        await self.process(message, first, second, origins, cfg["delete_original"])

    async def notice(self, channel, text: str, delay: float = 8) -> None:
        try:
            await channel.send(f"{self.bot.emoji('warning')} {text}", delete_after=delay)
        except discord.HTTPException:
            pass

    async def process(self, message, a1, a2, origins, delete_original: bool) -> None:
        bot, channel, user, guild = self.bot, message.channel, message.author, message.guild
        limit = config.MAX_IMAGE_MB * 1024 * 1024
        if a1.size > limit or a2.size > limit:
            await self.notice(channel, f"حجم الصورة كبير. الحد الأقصى {config.MAX_IMAGE_MB} ميجا لكل صورة.")
            return
        if user.id in self.busy:
            return
        if not is_staff(user) and config.COOLDOWN_SECONDS > 0:
            left = config.COOLDOWN_SECONDS - (time.time() - self.cooldowns.get(user.id, 0))
            if left > 0:
                await self.notice(channel, f"انتظر {int(left) + 1} ثانية قبل ما ترسل صور ثانية.", 5)
                return

        self.busy.add(user.id)
        try:
            async with channel.typing():
                d1, d2 = await asyncio.gather(a1.read(), a2.read())
                first_is_avatar = imaging.pick_avatar_index(imaging.probe(d1)[:2], imaging.probe(d2)[:2]) == 0
                av, bn = (d1, d2) if first_is_avatar else (d2, d1)
                async with self.sem:
                    data, ext = await asyncio.to_thread(
                        imaging.compose_avatar_banner, av, bn, int(guild.filesize_limit * 0.95))

                file = discord.File(io.BytesIO(data), filename=f"noir_{message.id}.{ext}")
                sent = await channel.send(content=f"**From:** {user.mention}", file=file,
                                          view=ResultView(bot))
        except imaging.ImageError:
            await self.notice(channel, "ما قدرت أعالج الصور. تأكد أنها صور صالحة وحجمها مناسب.")
            return
        except discord.HTTPException as exc:
            log.warning("فشل إرسال/قراءة الصور: %s", exc)
            await self.notice(channel, "صار خطأ أثناء رفع الصورة، جرب مرة ثانية.")
            return
        finally:
            self.busy.discard(user.id)

        self.cooldowns[user.id] = time.time()
        if len(self.cooldowns) > 500:
            cutoff = time.time() - 3600
            self.cooldowns = {k: v for k, v in self.cooldowns.items() if v > cutoff}

        # حفظ الصور الأصلية (للتنزيل والتعديل)
        f1, f2 = f"1{safe_ext(a1.filename)}", f"2{safe_ext(a2.filename)}"
        sdir = config.SESSIONS_DIR / str(sent.id)

        def write() -> None:
            sdir.mkdir(parents=True, exist_ok=True)
            (sdir / f1).write_bytes(d1)
            (sdir / f2).write_bytes(d2)

        await asyncio.to_thread(write)
        await bot.store.create_session(
            message_id=sent.id, channel_id=channel.id, guild_id=guild.id, user_id=user.id,
            avatar_first=first_is_avatar, file1=f1, file2=f2,
            name1=safe_name(a1.filename, "image1"), name2=safe_name(a2.filename, "image2"))

        if delete_original:
            for m in origins:
                try:
                    await m.delete()
                except discord.HTTPException:
                    pass

        await bot.log_event(guild, "تم إنشاء افتار وبنر",
                            f"{user.mention} في {channel.mention}\n[الرسالة]({sent.jump_url})")
        if channel.id in bot.store.line:  # الخط يجي بعد رسالة البوت
            await bot.send_line(channel)

    # ----------------------------------------------------------- أدوات الأزرار
    async def error(self, interaction: discord.Interaction, text: str, delay: float = 10) -> None:
        msg = f"{self.bot.emoji('warning')} {text}"
        if interaction.response.is_done():
            m = await interaction.followup.send(msg, ephemeral=True, wait=True)
            self.spawn(delete_later(m, delay))
        else:
            await interaction.response.send_message(msg, ephemeral=True, delete_after=delay)

    async def session_or_error(self, interaction: discord.Interaction):
        row = await self.bot.store.get_session(interaction.message.id)
        if row is None:
            await self.error(interaction, "انتهت صلاحية هذه الصورة، ما عاد أقدر أوصل لصورك الأصلية.")
        return row

    @staticmethod
    def owner_or_staff(interaction: discord.Interaction, row: dict) -> bool:
        return interaction.user.id == row["user_id"] or is_staff(interaction.user)

    async def cleanup_session(self, message_id: int) -> None:
        shutil.rmtree(config.SESSIONS_DIR / str(message_id), ignore_errors=True)
        await self.bot.store.delete_session(message_id)

    # ------------------------------------------------------------- زر الحذف
    async def on_delete(self, interaction: discord.Interaction) -> None:
        row = await self.bot.store.get_session(interaction.message.id)
        staff = is_staff(interaction.user)
        owner = row is not None and interaction.user.id == row["user_id"]
        if not (staff or (config.OWNER_CAN_DELETE and owner)):
            await self.error(interaction, MSG_NO_PERM if config.OWNER_CAN_DELETE else MSG_STAFF_ONLY)
            return
        await interaction.response.send_message(
            f"{self.bot.emoji('success')} تم حذف الصورة.", ephemeral=True, delete_after=6)
        try:
            await interaction.message.delete()
        except discord.HTTPException:
            pass
        if row is not None:
            await self.cleanup_session(row["message_id"])
        await self.bot.log_event(interaction.guild, "تم حذف صورة",
                                 f"حذفها {interaction.user.mention} في {interaction.channel.mention}")

    @commands.Cog.listener()
    async def on_raw_message_delete(self, payload: discord.RawMessageDeleteEvent) -> None:
        if payload.channel_id in self.bot.store.avatar:
            if await self.bot.store.get_session(payload.message_id):
                await self.cleanup_session(payload.message_id)

    # ----------------------------------------------------------- زر التعديل
    async def on_edit(self, interaction: discord.Interaction) -> None:
        row = await self.session_or_error(interaction)
        if row is None:
            return
        if not self.owner_or_staff(interaction, row):
            await self.error(interaction, MSG_NO_PERM)
            return
        mid = row["message_id"]
        if mid in self.edit_locks:
            await self.error(interaction, "جاري التعديل، انتظر ثواني.", 5)
            return
        self.edit_locks.add(mid)
        try:
            await interaction.response.defer()
            sdir = config.SESSIONS_DIR / str(mid)
            d1, d2 = await asyncio.to_thread(
                lambda: ((sdir / row["file1"]).read_bytes(), (sdir / row["file2"]).read_bytes()))
            new_first = not bool(row["avatar_first"])  # نبدّل بين الافتار والبنر
            av, bn = (d1, d2) if new_first else (d2, d1)
            async with self.sem:
                data, ext = await asyncio.to_thread(
                    imaging.compose_avatar_banner, av, bn, int(interaction.guild.filesize_limit * 0.95))
            file = discord.File(io.BytesIO(data), filename=f"noir_{mid}.{ext}")
            await interaction.edit_original_response(attachments=[file])
            await self.bot.store.set_session_swap(mid, new_first)
        except (OSError, imaging.ImageError):
            await self.error(interaction, "ما قدرت أعدّل الصورة، ممكن الصور الأصلية انحذفت.")
        except discord.HTTPException as exc:
            log.warning("فشل تعديل الرسالة: %s", exc)
            await self.error(interaction, "صار خطأ أثناء التعديل، جرب مرة ثانية.")
        finally:
            self.edit_locks.discard(mid)

    # ----------------------------------------------------------- زر التنزيل
    async def on_download(self, interaction: discord.Interaction) -> None:
        row = await self.session_or_error(interaction)
        if row is None:
            return
        if not self.owner_or_staff(interaction, row):
            await self.error(interaction, MSG_NO_PERM)
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        bot = self.bot
        sdir = config.SESSIONS_DIR / str(row["message_id"])
        avatar_file = row["file1"] if row["avatar_first"] else row["file2"]
        banner_file = row["file2"] if row["avatar_first"] else row["file1"]
        originals = [(sdir / avatar_file, f"avatar{Path(avatar_file).suffix}"),
                     (sdir / banner_file, f"banner{Path(banner_file).suffix}")]
        if not all(p.is_file() for p, _ in originals):
            await self.error(interaction, "الصور الأصلية غير موجودة (انحذفت بعد المدة المحددة).")
            return

        # صورة العرض: الكارد مع افتار العضو
        card_file = None
        try:
            avatar_bytes = await asyncio.to_thread(originals[0][0].read_bytes)
            async with self.sem:
                card, cext = await asyncio.to_thread(
                    imaging.compose_card, config.CARD_PATH, avatar_bytes,
                    int(interaction.guild.filesize_limit * 0.95))
            card_file = (card, cext)
        except (OSError, imaging.ImageError) as exc:
            log.warning("فشل تركيب الكارد: %s", exc)

        def build_files(with_card: bool) -> list[discord.File]:
            files = []
            if with_card and card_file:
                files.append(discord.File(io.BytesIO(card_file[0]), filename=f"card.{card_file[1]}"))
            files += [discord.File(p, filename=n) for p, n in originals]
            return files

        content = f"{bot.emoji('camera')} صورك الأصلية:"
        view = SendDMView(bot, originals)
        try:
            msg = await interaction.followup.send(content=content, files=build_files(True),
                                                  view=view, ephemeral=True, wait=True)
        except discord.HTTPException:
            try:  # يمكن الحجم كبير: نرسل الأصلية بدون الكارد
                msg = await interaction.followup.send(content=content, files=build_files(False),
                                                      view=view, ephemeral=True, wait=True)
            except discord.HTTPException:
                await self.error(interaction, "ما قدرت أعرض الصور هنا، جرب زر الإرسال بالخاص.")
                return
        self.spawn(delete_later(msg, config.EPHEMERAL_TTL))


async def setup(bot) -> None:
    await bot.add_cog(AvatarCog(bot))
