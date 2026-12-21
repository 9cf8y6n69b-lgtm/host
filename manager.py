"""تخزين الأقسام وتشغيل البوتات (بدون أي كود ديسكورد)."""
from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import zipfile
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"
SECTIONS, BOTS, STATE = DATA / "sections", DATA / "bots", DATA / "state.json"
ENTRIES = ("bot.py", "main.py")
MAX_UNZIPPED = 200 * 1024 * 1024


class Manager:
    def __init__(self) -> None:
        SECTIONS.mkdir(parents=True, exist_ok=True)
        BOTS.mkdir(parents=True, exist_ok=True)
        self.state = json.loads(STATE.read_text("utf-8")) if STATE.exists() else {"sections": [], "bots": {}}
        self.procs: dict[str, subprocess.Popen] = {}

    def save(self) -> None:
        tmp = STATE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), "utf-8")
        os.chmod(tmp, 0o600)  # فيه توكنات
        tmp.replace(STATE)

    def add_section(self, name: str) -> None:
        name = name.strip()
        if not re.fullmatch(r"[\w\- ]{1,50}", name):
            raise ValueError("اسم القسم: حروف وأرقام ومسافات فقط.")
        if name in self.state["sections"]:
            raise ValueError("القسم موجود.")
        if len(self.state["sections"]) >= 25:
            raise ValueError("وصلت الحد (25 قسم).")
        self.state["sections"].append(name)
        self.save()

    def section_dir(self, name: str) -> Path:
        if name not in self.state["sections"]:
            raise ValueError("القسم غير موجود.")
        return SECTIONS / str(self.state["sections"].index(name))

    @staticmethod
    def entry_of(folder: Path) -> Path | None:
        # الملف الرئيسي في جذر الـzip أو داخل مجلد واحد
        for base in [folder, *sorted(p for p in folder.glob("*") if p.is_dir())]:
            for name in ENTRIES:
                if (base / name).is_file():
                    return base / name
        return None

    def add_file(self, section: str, zip_path: Path) -> Path:
        target = self.section_dir(section)
        tmp = target.with_name(target.name + ".new")
        shutil.rmtree(tmp, ignore_errors=True)
        try:
            with zipfile.ZipFile(zip_path) as z:
                if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                    raise ValueError("الملف كبير بعد فك الضغط.")
                z.extractall(tmp)
            entry = self.entry_of(tmp)
            if not entry:
                raise ValueError("ما لقيت bot.py أو main.py داخل الملف.")
            root = entry.parent
            shutil.rmtree(target, ignore_errors=True)
            shutil.move(str(root), str(target))
            return target
        except zipfile.BadZipFile:
            raise ValueError("الملف لازم يكون zip سليم.") from None
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def free_port(self) -> int:
        used = {b["port"] for b in self.state["bots"].values()}
        start = int(os.getenv("PORT_START") or 20000)
        for port in range(start, start + 1000):
            if port in used:
                continue
            with socket.socket() as s:
                try:
                    s.bind(("0.0.0.0", port))
                    return port
                except OSError:
                    continue
        raise ValueError("ما فيه بورت فاضي.")

    def create_bot(self, bot_id: str, section: str, token: str, guild_id: int, owner: int) -> dict:
        source = self.section_dir(section)
        if not self.entry_of(source):
            raise ValueError("القسم ما فيه ملف. ارفعه بأمر /ملف.")
        old = self.state["bots"].get(bot_id)
        self.stop(bot_id)
        port = old["port"] if old else self.free_port()
        folder = BOTS / bot_id
        # ينسخ الكود ويترك بيانات البوت القديمة وملف توكن المصدر
        shutil.copytree(source, folder, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("data", "*.env", "__pycache__"))
        bot = {"section": section, "token": token, "guild": guild_id, "owner": owner, "port": port}
        self.state["bots"][bot_id] = bot
        self.save()
        return bot

    def start(self, bot_id: str) -> subprocess.Popen:
        bot = self.state["bots"][bot_id]
        folder = BOTS / bot_id
        entry = self.entry_of(folder)
        # ما نمرر أسرار بوت الاستضافة للبوتات المرفوعة
        env = {k: v for k, v in os.environ.items() if k not in ("HOST_TOKEN", "OWNER_IDS")}
        env.update(DISCORD_TOKEN=bot["token"], TOKEN=bot["token"], DEV_GUILD_ID=str(bot["guild"]),
                   GUILD_ID=str(bot["guild"]), PORT=str(bot["port"]), DASHBOARD_PORT=str(bot["port"]))
        with open(folder / "bot.log", "ab") as log:
            proc = subprocess.Popen([sys.executable, entry.name], cwd=entry.parent, env=env,
                                    stdout=log, stderr=subprocess.STDOUT)
        self.procs[bot_id] = proc
        return proc

    def stop(self, bot_id: str) -> None:
        proc = self.procs.pop(bot_id, None)
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()

    def remove(self, bot_id: str) -> None:
        self.stop(bot_id)
        self.state["bots"].pop(bot_id, None)
        self.save()
