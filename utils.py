"""دوال مساعدة مشتركة."""
from __future__ import annotations

import asyncio
import re

import discord

IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp")
_CUSTOM_EMOJI = re.compile(r"^<a?:\w{2,32}:\d{15,25}>$")
_CHANNEL_REF = re.compile(r"<#(\d+)>|\b(\d{15,25})\b")

MSG_NO_PERM = "ليس لديك صلاحية استخدام هذا الزر. فقط صاحب الصورة أو المالك يمكنه استخدامه."
MSG_STAFF_ONLY = "ليس لديك صلاحية استخدام هذا الزر. فقط الإدارة يمكنها استخدامه."


def is_image_attachment(att: discord.Attachment) -> bool:
    ct = (att.content_type or "").lower()
    if ct.startswith("image/"):
        return "svg" not in ct
    return att.filename.lower().endswith(IMAGE_EXT)


def message_has_image(message: discord.Message) -> bool:
    if any(is_image_attachment(a) for a in message.attachments):
        return True
    return any(e.type in ("image", "gifv") for e in message.embeds)


def safe_ext(filename: str) -> str:
    ext = "." + filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return ext if ext in IMAGE_EXT else ".png"


def safe_name(filename: str, fallback: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]", "_", filename.rsplit(".", 1)[0])[:40].strip("._")
    return (stem or fallback) + safe_ext(filename)


def is_staff(member) -> bool:
    """مالك السيرفر أو إداري (Administrator / Manage Server / Manage Messages)."""
    if not isinstance(member, discord.Member):
        return False
    p = member.guild_permissions
    return (member.id == member.guild.owner_id or p.administrator
            or p.manage_guild or p.manage_messages)


def valid_emoji_text(text: str) -> bool:
    text = text.strip()
    if not text:
        return False
    if _CUSTOM_EMOJI.match(text):
        return True
    # إيموجي يونيكود: لازم يحتوي رمز غير ASCII ولا يحتوي مسافات/حروف عادية
    return (any(ord(c) > 127 for c in text) and len(text) <= 16
            and not any(c.isspace() or c.isalpha() for c in text))


def parse_emoji(text: str) -> discord.PartialEmoji:
    return discord.PartialEmoji.from_str(text.strip())


def parse_channels(guild: discord.Guild, text: str):
    """يستخرج الرومات من نص فيه منشنات #روم أو آيديات. يرجع (صالحة، غير صالحة)."""
    seen, good, bad = set(), [], []
    for m in _CHANNEL_REF.finditer(text or ""):
        cid = int(m.group(1) or m.group(2))
        if cid in seen:
            continue
        seen.add(cid)
        ch = guild.get_channel_or_thread(cid)
        if isinstance(ch, (discord.TextChannel, discord.Thread, discord.VoiceChannel,
                           discord.StageChannel)):
            good.append(ch)
        else:
            bad.append(str(cid))
    return good, bad


def mentions(ids) -> str:
    ids = list(ids)
    return "، ".join(f"<#{i}>" for i in ids) if ids else "—"


async def delete_later(target, delay: float) -> None:
    """يحذف رسالة (أو رد تفاعل) بعد مدة. يتجاهل الأخطاء."""
    await asyncio.sleep(delay)
    try:
        if isinstance(target, discord.Interaction):
            await target.delete_original_response()
        else:
            await target.delete()
    except discord.HTTPException:
        pass
