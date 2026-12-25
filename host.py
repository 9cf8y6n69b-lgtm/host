"""بوت الاستضافة:  python host.py"""
from __future__ import annotations

import asyncio
import gzip
import io
import logging
import os
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

import aiohttp
import discord
from aiohttp import web
from discord import app_commands
from discord.ext import commands
from dotenv import load_dotenv

from manager import BOTS, Manager

load_dotenv(Path(__file__).resolve().parent / "host.env")
OWNERS = {int(x) for x in os.getenv("OWNER_IDS", "").replace(",", " ").split() if x.isdigit()}
m = Manager()


async def allowed(i: discord.Interaction) -> bool:
    if i.user.id in OWNERS:
        return True
    await i.response.send_message("هذا للمالك فقط.", ephemeral=True)
    return False


LOCKS: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


async def run(bot_id: str, fn, *args, **kwargs):
    """عملية وحدة لكل بوت، وبدون ما يتعلق بوت الاستضافة."""
    async with LOCKS[bot_id]:
        return await asyncio.to_thread(fn, *args, **kwargs)


def label(bot_id: str) -> str:
    return m.state["bots"][bot_id].get("name") or bot_id


async def identify(token: str) -> dict | None:
    async with aiohttp.ClientSession(headers={"Authorization": f"Bot {token}"}) as s:
        async with s.get("https://discord.com/api/v10/users/@me") as r:
            return await r.json() if r.status == 200 else None


def invite_link(bot_id: str) -> str:
    return f"https://discord.com/oauth2/authorize?client_id={bot_id}&scope=bot+applications.commands&permissions=8"


async def send_invite(i: discord.Interaction, bot_id: str) -> None:
    if bot_id not in m.state["bots"]:
        return await i.response.send_message("ما لقيته.", ephemeral=True)
    link = invite_link(bot_id)
    path = BOTS / bot_id / "invite.txt"
    text = path.read_text("utf-8-sig", "replace").strip() if path.is_file() else ""
    text = text or "### دعوة {name}\nاضغط الزر وضيف البوت لسيرفرك."
    text = text.replace("{name}", label(bot_id)).replace("{link}", link)[:3800]
    button = discord.ui.Button(label="دعوة البوت", url=link)  # أزرار الروابط رمادية
    await i.response.send_message(view=Card(text, [button]), allowed_mentions=discord.AllowedMentions.none())


async def reply(i: discord.Interaction, text: str) -> None:
    await i.followup.send(text, ephemeral=True)


async def deploy_bot(i: discord.Interaction, token: str, guild: str, source: Path, entry: str) -> None:
    if guild and not guild.isdigit():
        return await reply(i, "آيدي السيرفر أرقام فقط.")
    me = await identify(token)
    if not me:
        return await reply(i, "التوكن غلط.")
    bot_id = me["id"]
    if bot_id == str(i.client.user.id):
        return await reply(i, "لا تحط توكن بوت الاستضافة نفسه.")
    try:
        ok = await run(bot_id, m.deploy, bot_id, source, entry, token=token,
                       guild=int(guild) if guild else 0, owner=i.user.id, name=me["username"])
    except ValueError as e:
        return await reply(i, str(e))
    if not ok:
        return await reply(i, f"البوت {me['username']} طفى. شوف «عرض اللوقات».")
    await reply(i, f"اشتغل {me['username']} على البورت {m.state['bots'][bot_id]['port']}\n{invite_link(bot_id)}")


class Modal(discord.ui.Modal):
    async def on_error(self, i: discord.Interaction, error: Exception) -> None:
        if not isinstance(error, ValueError):
            logging.exception("خطأ", exc_info=error)
        await reply(i, str(error) if isinstance(error, ValueError) else "صار خطأ، شوف سجل الاستضافة.")


def file_field() -> discord.ui.Label:
    return discord.ui.Label(text="ملف البوت", description="zip أو py أو js",
                            component=discord.ui.FileUpload(min_values=1, max_values=1))


def entry_field() -> discord.ui.Label:
    return discord.ui.Label(text="الملف الرئيسي (اختياري)", description="مثال: src/index.js",
                            component=discord.ui.TextInput(required=False, max_length=100))


async def unpack_upload(attachment: discord.Attachment, tmp: str, wanted: str) -> tuple[Path, str]:
    path = Path(tmp) / Path(attachment.filename).name
    await attachment.save(path)
    return await asyncio.to_thread(m.unpack, path, Path(tmp) / "src_files", wanted)


class RunModal(Modal, title="تشغيل بوت"):
    def __init__(self) -> None:
        super().__init__()
        self.file = file_field()
        self.token = discord.ui.Label(text="توكن البوت", component=discord.ui.TextInput(max_length=100))
        self.guild = discord.ui.Label(text="آيدي السيرفر (اختياري)",
                                      component=discord.ui.TextInput(required=False, max_length=20))
        self.entry = entry_field()
        for item in (self.file, self.token, self.guild, self.entry):
            self.add_item(item)

    async def on_submit(self, i: discord.Interaction) -> None:
        await i.response.defer(ephemeral=True, thinking=True)
        with tempfile.TemporaryDirectory() as tmp:
            source, entry = await unpack_upload(self.file.component.values[0], tmp,
                                                self.entry.component.value.strip())
            await deploy_bot(i, self.token.component.value.strip(), self.guild.component.value.strip(),
                             source, entry)


class UpdateModal(Modal, title="تحديث ملف البوت"):
    def __init__(self, bot_id: str) -> None:
        super().__init__()
        self.bot_id = bot_id
        self.file = file_field()
        self.entry = entry_field()
        self.add_item(self.file)
        self.add_item(self.entry)

    async def on_submit(self, i: discord.Interaction) -> None:
        await i.response.defer(ephemeral=True, thinking=True)
        if self.bot_id not in m.state["bots"]:
            return await reply(i, "ما لقيته.")
        with tempfile.TemporaryDirectory() as tmp:
            source, entry = await unpack_upload(self.file.component.values[0], tmp,
                                                self.entry.component.value.strip())
            ok = await run(self.bot_id, m.deploy, self.bot_id, source, entry)
        await reply(i, "تم التحديث وهو شغال." if ok else "النسخة الجديدة طفت، ورجعت القديمة. شوف اللوقات.")


class TokenModal(Modal, title="تفعيل البوت"):
    token = discord.ui.TextInput(label="توكن البوت", max_length=100)
    guild = discord.ui.TextInput(label="آيدي السيرفر", max_length=20)

    def __init__(self, section: str) -> None:
        super().__init__()
        self.section = section

    async def on_submit(self, i: discord.Interaction) -> None:
        await i.response.defer(ephemeral=True, thinking=True)
        source = m.section_dir(self.section)
        entry = m.find_entry(source) if source.exists() else None
        if not entry:
            return await reply(i, "القسم ما فيه ملف. ارفعه بأمر /ملف.")
        await deploy_bot(i, self.token.value.strip(), self.guild.value.strip(), source,
                         entry.relative_to(source).as_posix())


class ActivateView(discord.ui.View):
    def __init__(self, section: str) -> None:
        super().__init__(timeout=300)
        self.section = section

    @discord.ui.button(label="فعّل البوت", style=discord.ButtonStyle.success)
    async def activate(self, i: discord.Interaction, _: discord.ui.Button) -> None:
        if await allowed(i):
            await i.response.send_modal(TokenModal(self.section))


class SectionSelect(discord.ui.Select):
    def __init__(self) -> None:
        options = [discord.SelectOption(label=s) for s in m.state["sections"]]
        super().__init__(placeholder="اختر القسم", options=options)

    async def callback(self, i: discord.Interaction) -> None:
        if await allowed(i):
            await i.response.send_message(f"القسم: {self.values[0]}", view=ActivateView(self.values[0]), ephemeral=True)


# ---------- لوحة التحكم (Components V2) ----------
class Btn(discord.ui.Button):
    """زر رمادي ينفذ الدالة المعطاة."""

    def __init__(self, text: str, action, **kwargs) -> None:
        super().__init__(label=text, style=discord.ButtonStyle.secondary, **kwargs)
        self.action = action

    async def callback(self, i: discord.Interaction) -> None:
        await self.action(i)


class Card(discord.ui.LayoutView):
    def __init__(self, text: str, *rows: list, timeout: float | None = 900) -> None:
        super().__init__(timeout=timeout)
        box = discord.ui.Container(discord.ui.TextDisplay(text))
        if rows:
            box.add_item(discord.ui.Separator())
        for row in rows:
            box.add_item(discord.ui.ActionRow(*row))
        self.add_item(box)

    async def interaction_check(self, i: discord.Interaction) -> bool:
        return await allowed(i)


class Picker(discord.ui.Select):
    def __init__(self, ids: list[str], action) -> None:
        options = [discord.SelectOption(label=label(b), value=b, description=m.status(b)) for b in ids]
        super().__init__(placeholder="اختر البوت", options=options)
        self.action = action

    async def callback(self, i: discord.Interaction) -> None:
        if self.values[0] not in m.state["bots"]:
            return await i.response.send_message("ما لقيته.", ephemeral=True)
        await self.action(i, self.values[0])


def picker_card(title: str, action, page: int = 0) -> Card:
    ids = list(m.state["bots"])
    pages = max(1, (len(ids) + 24) // 25)
    rows = [[Picker(ids[page * 25:(page + 1) * 25], action)]]
    if pages > 1:
        async def turn(i: discord.Interaction, step: int) -> None:
            await i.response.edit_message(view=picker_card(title, action, (page + step) % pages))
        rows.append([Btn("السابق", lambda i: turn(i, -1)), Btn("التالي", lambda i: turn(i, 1))])
    return Card(title, *rows)


async def open_picker(i: discord.Interaction, title: str, action) -> None:
    if not m.state["bots"]:
        return await i.response.send_message("ما فيه بوتات للحين.", ephemeral=True)
    await i.response.send_message(view=picker_card(title, action), ephemeral=True)


def control_card(bot_id: str, note: str = "") -> Card:
    bot = m.state["bots"][bot_id]
    text = (f"### {label(bot_id)}\nالحالة: {m.status(bot_id)}\n"
            f"الملف: `{bot.get('entry', '-')}`\nالبورت: {bot['port']}")
    if note:
        text += f"\n\n{note}"

    async def operate(i: discord.Interaction, fn, *args, done: str, failed: str = "") -> None:
        if bot_id not in m.state["bots"]:
            return await i.response.send_message("ما لقيته.", ephemeral=True)
        await i.response.defer()
        try:
            result = await run(bot_id, fn, bot_id, *args)
            msg = failed if result is False else done
        except ValueError as e:
            msg = str(e)
        await i.edit_original_response(view=control_card(bot_id, msg))

    async def refresh(i: discord.Interaction) -> None:
        await i.response.edit_message(view=control_card(bot_id))

    return Card(
        text,
        [Btn("حالة البوت", refresh),
         Btn("طفّي", lambda i: operate(i, m.stop, True, done="تم الإطفاء.")),
         Btn("رستارت", lambda i: operate(i, m.restart, done="تمت إعادة التشغيل.",
                                          failed="طفى بعد التشغيل، شوف اللوقات."))],
        [Btn("تحديث الملف", lambda i: i.response.send_modal(UpdateModal(bot_id))),
         Btn("اللوقات", lambda i: log_menu(i, bot_id)),
         Btn("الدعوة", lambda i: send_invite(i, bot_id))],
    )


async def log_menu(i: discord.Interaction, bot_id: str) -> None:
    card = Card(f"### لوقات {label(bot_id)}\nكيف تبيها؟",
                [Btn("رسالة", lambda x: log_pages(x, bot_id)), Btn("ملف كامل", lambda x: log_file(x, bot_id))])
    await i.response.send_message(view=card, ephemeral=True)


def log_card(bot_id: str, pages: list[str], n: int) -> Card:
    async def go(i: discord.Interaction, to: int) -> None:
        await i.response.edit_message(view=log_card(bot_id, pages, to))

    row = [Btn("الأقدم", lambda i: go(i, n - 1), disabled=n == 0),
           Btn("الأحدث", lambda i: go(i, n + 1), disabled=n == len(pages) - 1),
           Btn("ملف كامل", lambda i: log_file(i, bot_id))]
    return Card(f"**{label(bot_id)}** — صفحة {n + 1}/{len(pages)}\n```\n{pages[n]}\n```", row)


async def log_pages(i: discord.Interaction, bot_id: str) -> None:
    text = m.read_log(bot_id).replace("`" * 3, "'" * 3)
    if not text.strip():
        return await i.response.send_message("اللوق فاضي.", ephemeral=True)
    pages = [text[p:p + 3500] for p in range(0, len(text), 3500)]
    await i.response.send_message(view=log_card(bot_id, pages, len(pages) - 1), ephemeral=True)


async def log_file(i: discord.Interaction, bot_id: str) -> None:
    await i.response.defer(ephemeral=True, thinking=True)
    data = m.read_log(bot_id).encode()
    if not data:
        return await reply(i, "اللوق فاضي.")
    name, limit = f"{bot_id}.log", 8 * 1024 * 1024
    if len(data) > limit:
        packed = gzip.compress(data)
        if len(packed) <= limit:
            data, name = packed, name + ".gz"
        else:
            data = data[-limit:]
    await i.followup.send(file=discord.File(io.BytesIO(data), name), ephemeral=True)


async def show_running(i: discord.Interaction) -> None:
    lines = [f"🟢 **{label(b)}** — `{m.state['bots'][b].get('entry', '-')}`"
             for b in m.state["bots"] if m.is_running(b)]
    text = f"### البوتات المشتغلة ({len(lines)})\n" + ("\n".join(lines)[:3800] or "ما فيه بوت شغال.")
    await i.response.send_message(view=Card(text), ephemeral=True)


async def show_control(i: discord.Interaction) -> None:
    async def chosen(x: discord.Interaction, bot_id: str) -> None:
        await x.response.edit_message(view=control_card(bot_id))
    await open_picker(i, "### التحكم بالبوتات", chosen)


async def show_run(i: discord.Interaction) -> None:
    await i.response.send_modal(RunModal())


async def show_logs(i: discord.Interaction) -> None:
    await open_picker(i, "### عرض اللوقات", log_menu)


def main_panel() -> Card:
    # custom_id ثابت عشان الأزرار تشتغل حتى بعد رستارت الاستضافة
    return Card(
        "## لوحة الاستضافة\nبوتات Python و JavaScript",
        [Btn("البوتات المشتغلة", show_running, custom_id="panel:running"),
         Btn("التحكم بالبوتات", show_control, custom_id="panel:control")],
        [Btn("تشغيل بوت", show_run, custom_id="panel:run"),
         Btn("عرض اللوقات", show_logs, custom_id="panel:logs")],
        timeout=None,
    )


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
        self.add_view(main_panel())
        await self.tree.sync()
        for bot_id, bot in list(m.state["bots"].items()):  # يعيد تشغيل البوتات بعد إعادة التشغيل
            if bot.get("stopped"):
                continue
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


@client.tree.command(name="ملف", description="رفع ملف البوت (zip / py / js) للقسم")
@app_commands.autocomplete(القسم=section_names)
async def upload(i: discord.Interaction, القسم: str, الملف: discord.Attachment):
    if not await allowed(i):
        return
    await i.response.defer(ephemeral=True, thinking=True)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / Path(الملف.filename).name
        await الملف.save(path)
        try:
            m.add_file(القسم, path)
        except ValueError as e:
            return await reply(i, str(e))
    await reply(i, "تم رفع الملف.")


@client.tree.command(name="تحكم", description="إرسال لوحة التحكم")
async def control_panel(i: discord.Interaction):
    if await allowed(i):
        await i.response.send_message(view=main_panel())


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
    await run(ايدي_البوت, m.remove, ايدي_البوت)
    await i.followup.send("تم الإيقاف.", ephemeral=True)


if __name__ == "__main__":
    token = os.getenv("HOST_TOKEN", "").strip()
    if not token or not OWNERS:
        raise SystemExit("عبّي HOST_TOKEN و OWNER_IDS في host.env")
    client.run(token)
