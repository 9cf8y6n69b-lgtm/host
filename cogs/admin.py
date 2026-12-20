"""أوامر الإعداد: /setup /autoreact /autoline /avatar /status"""
from __future__ import annotations

import logging
import re
from typing import Optional

import discord
from discord import app_commands
from discord.ext import commands

import config
from utils import is_image_attachment, mentions, parse_channels, parse_emoji, safe_ext, valid_emoji_text

log = logging.getLogger("noir.admin")

TARGETS = {"all": "الكل", "images": "الصور فقط", "messages": "الرسائل النصية فقط"}
MODES = {"bot": "بعد رسالة البوت فقط", "all": "بعد أي رسالة أو صورة"}
STREAM_URL_RE = re.compile(r"^https?://(www\.)?(twitch\.tv|youtube\.com|youtu\.be)/\S+$", re.I)

TARGET_CHOICES = [app_commands.Choice(name=v, value=k) for k, v in TARGETS.items()]
MODE_CHOICES = [app_commands.Choice(name=v, value=k) for k, v in MODES.items()]
STATUS_CHOICES = [
    app_commands.Choice(name="بث (Streaming)", value="streaming"),
    app_commands.Choice(name="يلعب (Playing)", value="playing"),
    app_commands.Choice(name="يستمع (Listening)", value="listening"),
    app_commands.Choice(name="يشاهد (Watching)", value="watching"),
    app_commands.Choice(name="يتنافس (Competing)", value="competing"),
]


# --------------------------------------------------------------------------- #
# لوحة /setup
# --------------------------------------------------------------------------- #
class Panel(discord.ui.View):
    page = "main"

    def __init__(self, cog: "AdminCog", owner_id: int, guild: discord.Guild) -> None:
        super().__init__(timeout=600)
        self.cog = cog
        self.bot = cog.bot
        self.owner_id = owner_id
        self.guild = guild

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id != self.owner_id:
            await interaction.response.send_message("هذه اللوحة مو لك. اكتب /setup لتفتح لوحتك.", ephemeral=True)
            return False
        return True

    def add_button(self, label: str, callback, row: int | None = None) -> discord.ui.Button:
        button = discord.ui.Button(style=discord.ButtonStyle.secondary, label=label, row=row)
        button.callback = callback
        self.add_item(button)
        return button

    async def go(self, interaction: discord.Interaction, view: "Panel") -> None:
        await interaction.response.edit_message(embed=self.cog.panel_embed(self.guild, view.page), view=view)

    async def back(self, interaction: discord.Interaction) -> None:
        await self.go(interaction, MainPanel(self.cog, self.owner_id, self.guild))

    def refreshed(self) -> "Panel":
        return type(self)(self.cog, self.owner_id, self.guild)


class MainPanel(Panel):
    page = "main"

    def __init__(self, cog, owner_id, guild) -> None:
        super().__init__(cog, owner_id, guild)
        self.add_button("الافتار والبنر", self.open_avatar)
        self.add_button("الرياكشن", self.open_react)
        self.add_button("الخط", self.open_line)
        self.add_button("عام", self.open_general)

    async def open_avatar(self, i): await self.go(i, AvatarPanel(self.cog, self.owner_id, self.guild))
    async def open_react(self, i): await self.go(i, ReactPanel(self.cog, self.owner_id, self.guild))
    async def open_line(self, i): await self.go(i, LinePanel(self.cog, self.owner_id, self.guild))
    async def open_general(self, i): await self.go(i, GeneralPanel(self.cog, self.owner_id, self.guild))


class AvatarPanel(Panel):
    page = "avatar"

    def __init__(self, cog, owner_id, guild) -> None:
        super().__init__(cog, owner_id, guild)
        store = self.bot.store
        current = [c for c in (guild.get_channel(i) for i in store.avatar_channels_of(guild.id)) if c]
        self.select = discord.ui.ChannelSelect(
            placeholder="اختر رومات الافتار والبنر", channel_types=[discord.ChannelType.text],
            min_values=0, max_values=25, default_values=current, row=0)
        self.select.callback = self.on_select
        self.add_item(self.select)
        deleting = bool(current) and all(store.avatar[c.id]["delete_original"] for c in current)
        self.add_button("حذف رسالة العضو الأصلية: " + ("مفعّل" if deleting else "معطّل"), self.on_toggle, row=1)
        self.add_button("رجوع", self.back, row=1)

    async def on_select(self, interaction: discord.Interaction) -> None:
        await self.bot.store.replace_avatar_channels(self.guild.id, [c.id for c in self.select.values])
        await self.go(interaction, self.refreshed())

    async def on_toggle(self, interaction: discord.Interaction) -> None:
        await self.bot.store.toggle_delete_original(self.guild.id)
        await self.go(interaction, self.refreshed())


class EmojiModal(discord.ui.Modal, title="الرياكشن التلقائي"):
    emoji = discord.ui.TextInput(label="الإيموجي", placeholder="إيموجي عادي أو <:name:123456789012345678>",
                                 max_length=64)

    def __init__(self, panel: "ReactPanel") -> None:
        super().__init__()
        self.panel = panel

    async def on_submit(self, interaction: discord.Interaction) -> None:
        text = str(self.emoji.value).strip()
        p = self.panel
        if not valid_emoji_text(text):
            await interaction.response.send_message("الإيموجي غير صالح.", ephemeral=True)
            return
        await p.bot.store.add_react(p.guild.id, p.chosen, text, p.target)
        await p.go(interaction, p.refreshed())


class ReactPanel(Panel):
    page = "react"

    def __init__(self, cog, owner_id, guild) -> None:
        super().__init__(cog, owner_id, guild)
        store = self.bot.store
        self.chosen: list[int] = []
        self.target = "all"
        self.select = discord.ui.ChannelSelect(
            placeholder="اختر الرومات (ثم حدد الإيموجي)", channel_types=[discord.ChannelType.text],
            min_values=0, max_values=25, row=0)
        self.select.callback = self.on_channels
        self.add_item(self.select)
        self.target_select = discord.ui.Select(
            placeholder="على ايش يحط الرياكشن؟", row=1,
            options=[discord.SelectOption(label=v, value=k, default=(k == "all")) for k, v in TARGETS.items()])
        self.target_select.callback = self.on_target
        self.add_item(self.target_select)
        self.add_button("تحديد الإيموجي وحفظ", self.on_emoji, row=2)
        self.add_button("إزالة الرياكشن من المحدد", self.on_clear, row=2)
        self.add_button("رجوع", self.back, row=2)

    async def on_channels(self, interaction: discord.Interaction) -> None:
        self.chosen = [c.id for c in self.select.values]
        await interaction.response.defer()

    async def on_target(self, interaction: discord.Interaction) -> None:
        self.target = self.target_select.values[0]
        await interaction.response.defer()

    async def on_emoji(self, interaction: discord.Interaction) -> None:
        if not self.chosen:
            await interaction.response.send_message("اختر روم واحد على الأقل أول.", ephemeral=True)
            return
        await interaction.response.send_modal(EmojiModal(self))

    async def on_clear(self, interaction: discord.Interaction) -> None:
        if not self.chosen:
            await interaction.response.send_message("اختر الرومات اللي تبي تشيل منها الرياكشن.", ephemeral=True)
            return
        await self.bot.store.remove_react(self.chosen)
        await self.go(interaction, self.refreshed())


class LinePanel(Panel):
    page = "line"

    def __init__(self, cog, owner_id, guild) -> None:
        super().__init__(cog, owner_id, guild)
        store = self.bot.store
        current_modes = store.line_of(guild.id)
        self.mode = next(iter(current_modes.values()), "bot")
        current = [c for c in (guild.get_channel(i) for i in current_modes) if c]
        self.select = discord.ui.ChannelSelect(
            placeholder="اختر رومات الخط", channel_types=[discord.ChannelType.text],
            min_values=0, max_values=25, default_values=current, row=0)
        self.select.callback = self.on_channels
        self.add_item(self.select)
        self.mode_select = discord.ui.Select(
            placeholder="متى يرسل الخط؟", row=1,
            options=[discord.SelectOption(label=v, value=k, default=(k == self.mode)) for k, v in MODES.items()])
        self.mode_select.callback = self.on_mode
        self.add_item(self.mode_select)
        self.add_button("رجوع", self.back, row=2)

    async def on_channels(self, interaction: discord.Interaction) -> None:
        await self.bot.store.replace_line_channels(self.guild.id, [c.id for c in self.select.values], self.mode)
        await self.go(interaction, self.refreshed())

    async def on_mode(self, interaction: discord.Interaction) -> None:
        mode = self.mode_select.values[0]
        await self.bot.store.add_line(self.guild.id, list(self.bot.store.line_of(self.guild.id)), mode)
        await self.go(interaction, self.refreshed())


class GeneralPanel(Panel):
    page = "general"

    def __init__(self, cog, owner_id, guild) -> None:
        super().__init__(cog, owner_id, guild)
        cfg = self.bot.store.guild(guild.id)
        log_ch = guild.get_channel(cfg["log_channel"]) if cfg["log_channel"] else None
        roles = [r for r in (guild.get_role(i) for i in cfg["ignored_roles"]) if r]
        self.log_select = discord.ui.ChannelSelect(
            placeholder="روم اللوق (اختياري)", channel_types=[discord.ChannelType.text],
            min_values=0, max_values=1, default_values=[log_ch] if log_ch else [], row=0)
        self.log_select.callback = self.on_log
        self.add_item(self.log_select)
        self.role_select = discord.ui.RoleSelect(
            placeholder="رتب مستثناة من الرياكشن والخط", min_values=0, max_values=25,
            default_values=roles, row=1)
        self.role_select.callback = self.on_roles
        self.add_item(self.role_select)
        self.add_button("رجوع", self.back, row=2)

    async def on_log(self, interaction: discord.Interaction) -> None:
        values = self.log_select.values
        await self.bot.store.set_log_channel(self.guild.id, values[0].id if values else None)
        await self.go(interaction, self.refreshed())

    async def on_roles(self, interaction: discord.Interaction) -> None:
        await self.bot.store.set_ignored_roles(self.guild.id, [r.id for r in self.role_select.values])
        await self.go(interaction, self.refreshed())


# --------------------------------------------------------------------------- #
class AdminCog(commands.Cog):
    def __init__(self, bot) -> None:
        self.bot = bot

    # ------------------------------------------------------------- helpers
    def ok(self, text: str) -> str:
        return f"{self.bot.emoji('success')} {text}"

    def bad(self, text: str) -> str:
        return f"{self.bot.emoji('warning')} {text}"

    async def need_channels(self, interaction: discord.Interaction, text: str):
        good, bad = parse_channels(interaction.guild, text)
        if not good:
            await interaction.response.send_message(
                self.bad("ما لقيت أي روم صالح. اكتب الرومات بمنشن مثل: #general #chat"), ephemeral=True)
            return None
        return good, bad

    @staticmethod
    def skipped(bad: list[str]) -> str:
        return f"\nتم تجاهل: {', '.join(bad)}" if bad else ""

    def panel_embed(self, guild: discord.Guild, page: str) -> discord.Embed:
        st = self.bot.store
        cfg = st.guild(guild.id)
        embed = discord.Embed(color=0x2B2D31)
        embed.title = {"main": "لوحة الإعداد", "avatar": "الافتار والبنر", "react": "الرياكشن التلقائي",
                       "line": "الخط التلقائي", "general": "إعدادات عامة"}[page]

        avatar_rooms = mentions(st.avatar_channels_of(guild.id))
        react_lines = []
        for cid, items in st.react_of(guild.id).items():
            react_lines.append(f"<#{cid}> ← " + "، ".join(f"{x['emoji']} ({TARGETS[x['target']]})" for x in items))
        line_lines = [f"<#{c}> ← {MODES[m]}" for c, m in st.line_of(guild.id).items()]
        line_state = "موجودة" if cfg["line_file"] else "ما انرفعت (استخدم /autoline image)"
        log_ch = f"<#{cfg['log_channel']}>" if cfg["log_channel"] else "—"
        roles = "، ".join(f"<@&{r}>" for r in cfg["ignored_roles"]) or "—"

        if page in ("main", "avatar"):
            embed.add_field(name="رومات الافتار والبنر", value=avatar_rooms, inline=False)
        if page in ("main", "react"):
            embed.add_field(name="الرياكشن", value="\n".join(react_lines) or "—", inline=False)
        if page in ("main", "line"):
            embed.add_field(name=f"الخط (الصورة: {line_state})", value="\n".join(line_lines) or "—", inline=False)
        if page in ("main", "general"):
            embed.add_field(name="روم اللوق", value=log_ch, inline=True)
            embed.add_field(name="الرتب المستثناة", value=roles, inline=True)
        if page == "react":
            embed.set_footer(text="اختر الرومات ونوع الرسائل، ثم اضغط «تحديد الإيموجي وحفظ».")
        return embed

    # -------------------------------------------------------------- /setup
    @app_commands.command(name="setup", description="لوحة إعداد البوت")
    @app_commands.guild_only()
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    async def setup_cmd(self, interaction: discord.Interaction) -> None:
        view = MainPanel(self, interaction.user.id, interaction.guild)
        await interaction.response.send_message(embed=self.panel_embed(interaction.guild, "main"),
                                                view=view, ephemeral=True)

    # ---------------------------------------------------------- /autoreact
    autoreact = app_commands.Group(name="autoreact", description="رياكشن تلقائي على الرسائل والصور",
                                   guild_only=True, default_permissions=discord.Permissions(manage_guild=True))

    @autoreact.command(name="add", description="إضافة رياكشن تلقائي لروم أو أكثر")
    @app_commands.describe(channels="الرومات (منشن أكثر من روم)", emoji="الإيموجي",
                           target="على ايش يحط الرياكشن؟")
    @app_commands.choices(target=TARGET_CHOICES)
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoreact_add(self, interaction: discord.Interaction, channels: str, emoji: str,
                            target: Optional[app_commands.Choice[str]] = None) -> None:
        emoji = emoji.strip()
        if not valid_emoji_text(emoji):
            await interaction.response.send_message(self.bad("الإيموجي غير صالح."), ephemeral=True)
            return
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        value = target.value if target else "all"
        await self.bot.store.add_react(interaction.guild.id, [c.id for c in good], str(parse_emoji(emoji)), value)
        await interaction.response.send_message(
            self.ok(f"تم تفعيل الرياكشن {emoji} ({TARGETS[value]}) في: {mentions(c.id for c in good)}")
            + self.skipped(bad), ephemeral=True)

    @autoreact.command(name="remove", description="إزالة الرياكشن التلقائي من روم أو أكثر")
    @app_commands.describe(channels="الرومات", emoji="إيموجي محدد (اتركه فاضي لإزالة الكل)")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoreact_remove(self, interaction: discord.Interaction, channels: str,
                               emoji: Optional[str] = None) -> None:
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        value = str(parse_emoji(emoji)) if emoji and valid_emoji_text(emoji) else None
        await self.bot.store.remove_react([c.id for c in good], value)
        await interaction.response.send_message(
            self.ok(f"تمت الإزالة من: {mentions(c.id for c in good)}") + self.skipped(bad), ephemeral=True)

    @autoreact.command(name="list", description="عرض رومات الرياكشن التلقائي")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoreact_list(self, interaction: discord.Interaction) -> None:
        await interaction.response.send_message(embed=self.panel_embed(interaction.guild, "react"), ephemeral=True)

    # ----------------------------------------------------------- /autoline
    autoline = app_commands.Group(name="autoline", description="خط تلقائي",
                                  guild_only=True, default_permissions=discord.Permissions(manage_guild=True))

    @autoline.command(name="image", description="رفع صورة الخط")
    @app_commands.describe(image="صورة الخط (PNG / JPG / GIF / WebP)")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoline_image(self, interaction: discord.Interaction, image: discord.Attachment) -> None:
        if not is_image_attachment(image) or image.size > 8 * 1024 * 1024:
            await interaction.response.send_message(self.bad("ارفع صورة صالحة بحجم أقل من 8 ميجا."), ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True)
        gid = interaction.guild.id
        old = self.bot.store.guild(gid).get("line_file")
        filename = f"line_{gid}{safe_ext(image.filename)}"
        (config.LINES_DIR / filename).write_bytes(await image.read())
        if old and old != filename:
            (config.LINES_DIR / old).unlink(missing_ok=True)
        await self.bot.store.set_line_file(gid, filename)
        await interaction.followup.send(self.ok("تم حفظ صورة الخط."), ephemeral=True)

    @autoline.command(name="add", description="تفعيل الخط في روم أو أكثر")
    @app_commands.describe(channels="الرومات (منشن أكثر من روم)", mode="متى يرسل الخط؟")
    @app_commands.choices(mode=MODE_CHOICES)
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoline_add(self, interaction: discord.Interaction, channels: str,
                           mode: Optional[app_commands.Choice[str]] = None) -> None:
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        value = mode.value if mode else "bot"
        await self.bot.store.add_line(interaction.guild.id, [c.id for c in good], value)
        note = "" if self.bot.store.guild(interaction.guild.id)["line_file"] else \
            "\nما رفعت صورة الخط بعد، استخدم /autoline image"
        await interaction.response.send_message(
            self.ok(f"تم تفعيل الخط ({MODES[value]}) في: {mentions(c.id for c in good)}")
            + self.skipped(bad) + note, ephemeral=True)

    @autoline.command(name="remove", description="إيقاف الخط في روم أو أكثر")
    @app_commands.describe(channels="الرومات")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoline_remove(self, interaction: discord.Interaction, channels: str) -> None:
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        await self.bot.store.remove_line([c.id for c in good])
        await interaction.response.send_message(
            self.ok(f"تم إيقاف الخط في: {mentions(c.id for c in good)}") + self.skipped(bad), ephemeral=True)

    @autoline.command(name="list", description="عرض رومات الخط")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def autoline_list(self, interaction: discord.Interaction) -> None:
        await interaction.response.send_message(embed=self.panel_embed(interaction.guild, "line"), ephemeral=True)

    # ------------------------------------------------------------- /avatar
    avatar = app_commands.Group(name="avatar", description="رومات الافتار والبنر",
                                guild_only=True, default_permissions=discord.Permissions(manage_guild=True))

    @avatar.command(name="add", description="تفعيل نظام الافتار والبنر في روم أو أكثر")
    @app_commands.describe(channels="الرومات (منشن أكثر من روم)",
                           delete_original="يحذف رسالة العضو الأصلية بعد التركيب؟")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def avatar_add(self, interaction: discord.Interaction, channels: str,
                         delete_original: bool = False) -> None:
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        await self.bot.store.set_avatar_channels(interaction.guild.id, [c.id for c in good], delete_original)
        await interaction.response.send_message(
            self.ok(f"تم تفعيل الافتار والبنر في: {mentions(c.id for c in good)}") + self.skipped(bad),
            ephemeral=True)

    @avatar.command(name="remove", description="إيقاف نظام الافتار والبنر في روم أو أكثر")
    @app_commands.describe(channels="الرومات")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def avatar_remove(self, interaction: discord.Interaction, channels: str) -> None:
        found = await self.need_channels(interaction, channels)
        if not found:
            return
        good, bad = found
        await self.bot.store.remove_avatar_channels([c.id for c in good])
        await interaction.response.send_message(
            self.ok(f"تم الإيقاف في: {mentions(c.id for c in good)}") + self.skipped(bad), ephemeral=True)

    @avatar.command(name="list", description="عرض رومات الافتار والبنر")
    @app_commands.checks.has_permissions(manage_guild=True)
    async def avatar_list(self, interaction: discord.Interaction) -> None:
        await interaction.response.send_message(embed=self.panel_embed(interaction.guild, "avatar"), ephemeral=True)

    # ------------------------------------------------------------- /status
    @app_commands.command(name="status", description="تغيير حالة البوت (بث / لعب / استماع ...)")
    @app_commands.describe(kind="نوع الحالة", text="النص", url="رابط البث (تويتش أو يوتيوب) - للبث فقط")
    @app_commands.rename(kind="type")
    @app_commands.choices(kind=STATUS_CHOICES)
    async def status_cmd(self, interaction: discord.Interaction, kind: app_commands.Choice[str],
                         text: str, url: Optional[str] = None) -> None:
        user = interaction.user
        if not (await self.bot.is_owner(user) or user.id in config.OWNER_IDS):
            await interaction.response.send_message(self.bad("هذا الأمر لمالك البوت فقط."), ephemeral=True)
            return
        text = text.strip()[:128]
        if not text:
            await interaction.response.send_message(self.bad("اكتب نص الحالة."), ephemeral=True)
            return
        if kind.value == "streaming":
            url = (url or await self.bot.store.get_setting("status_url", config.DEFAULT_STREAM_URL) or "").strip()
            if not STREAM_URL_RE.match(url):
                await interaction.response.send_message(
                    self.bad("حالة البث تحتاج رابط تويتش أو يوتيوب صحيح، مثل: https://www.twitch.tv/اسمك"),
                    ephemeral=True)
                return
            await self.bot.store.set_setting("status_url", url)
        await self.bot.store.set_setting("status_type", kind.value)
        await self.bot.store.set_setting("status_text", text)
        await self.bot.apply_status()
        await interaction.response.send_message(self.ok("تم تغيير حالة البوت."), ephemeral=True)


async def setup(bot) -> None:
    await bot.add_cog(AdminCog(bot))
