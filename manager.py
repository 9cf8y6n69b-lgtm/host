"""تخزين الأقسام وتشغيل البوتات (بدون أي كود ديسكورد)."""
from __future__ import annotations

import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"
SECTIONS, BOTS, STATE = DATA / "sections", DATA / "bots", DATA / "state.json"
ENTRIES = ("bot.py", "main.py", "index.js", "bot.js", "main.js")
SUFFIXES = (".py", ".js", ".mjs", ".cjs")
SKIP = ("*.env", "__pycache__", "node_modules", ".venv", "bot.log")
MAX_UNZIPPED = 200 * 1024 * 1024
START_WAIT = 8


class Manager:
    def __init__(self) -> None:
        SECTIONS.mkdir(parents=True, exist_ok=True)
        BOTS.mkdir(parents=True, exist_ok=True)
        self.state = json.loads(STATE.read_text("utf-8")) if STATE.exists() else {"sections": [], "bots": {}}
        self.procs: dict[str, subprocess.Popen] = {}
        self.lock = threading.RLock()

    def save(self) -> None:
        with self.lock:
            tmp = STATE.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), "utf-8")
            os.chmod(tmp, 0o600)  # فيه توكنات
            tmp.replace(STATE)

    # ---------- الملفات ----------
    @staticmethod
    def find_entry(folder: Path, wanted: str = "") -> Path | None:
        if wanted:
            for path in (folder / wanted, folder / "src" / wanted):
                if path.is_file() and path.suffix in SUFFIXES and folder.resolve() in path.resolve().parents:
                    return path
            return None
        try:
            main = json.loads((folder / "package.json").read_text("utf-8")).get("main")
            if main and (folder / main).is_file() and folder.resolve() in (folder / main).resolve().parents:
                return folder / main
        except (OSError, ValueError, AttributeError):
            pass
        subs = sorted(p for p in folder.glob("*") if p.is_dir() and p.name not in ("node_modules", ".venv"))
        for base in [folder, *subs]:
            for name in ENTRIES:
                if (base / name).is_file():
                    return base / name
        files = [p for p in folder.glob("*") if p.is_file() and p.suffix in SUFFIXES]
        return files[0] if len(files) == 1 else None

    def unpack(self, upload: Path, dest: Path, wanted: str = "") -> tuple[Path, str]:
        """يفك zip أو ينسخ ملف py/js، ويرجع (مجلد المشروع، الملف الرئيسي)."""
        dest.mkdir(parents=True, exist_ok=True)
        suffix = upload.suffix.lower()
        if suffix in SUFFIXES:
            name = re.sub(r"[^\w.\-]", "_", upload.name)
            shutil.copy(upload, dest / name)
            return dest, name
        if suffix != ".zip":
            raise ValueError("ارفع ملف zip أو py أو js.")
        try:
            with zipfile.ZipFile(upload) as z:
                if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                    raise ValueError("الملف كبير بعد فك الضغط.")
                z.extractall(dest)
        except zipfile.BadZipFile:
            raise ValueError("الملف لازم يكون zip سليم.") from None
        root = dest
        while True:
            items = [p for p in root.iterdir() if p.name != "__MACOSX"]
            if len(items) != 1 or not items[0].is_dir() or items[0].name == "src":
                break
            root = items[0]
        entry = self.find_entry(root, wanted)
        if not entry:
            raise ValueError("ما لقيت الملف الرئيسي. اكتب اسمه، أو سمّه main.py أو index.js.")
        # المشروع داخل مجلد فرعي وجنبه ملفات ثانية
        parent = entry.parent
        if parent != root and parent.name != "src" and not (root / "package.json").exists():
            root = parent
        return root, entry.relative_to(root).as_posix()

    # ---------- الأقسام ----------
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

    def add_file(self, section: str, upload: Path) -> None:
        target = self.section_dir(section)
        tmp = target.with_name(target.name + ".new")
        shutil.rmtree(tmp, ignore_errors=True)
        try:
            root, _ = self.unpack(upload, tmp)
            shutil.rmtree(target, ignore_errors=True)
            shutil.move(str(root), str(target))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    # ---------- النشر ----------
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

    def deploy(self, bot_id: str, source: Path, entry: str, **meta) -> bool:
        """تشغيل جديد أو تحديث. لو التحديث طفى يرجع النسخة القديمة. يرجع True لو اشتغل."""
        old = self.state["bots"].get(bot_id)
        folder, backup = BOTS / bot_id, BOTS / f"{bot_id}.bak"
        self.stop(bot_id)
        shutil.rmtree(backup, ignore_errors=True)
        if folder.exists():
            folder.rename(backup)
            shutil.copytree(backup, folder, symlinks=True)
        else:
            folder.mkdir(parents=True)
        keep_data = (folder / "data").exists()

        def ignore(path: str, names: list[str]) -> set[str]:
            skipped = shutil.ignore_patterns(*SKIP)(path, names)
            if keep_data and Path(path) == source and "data" in names:
                skipped = set(skipped) | {"data"}
            return set(skipped)

        ok = False
        try:
            shutil.copytree(source, folder, dirs_exist_ok=True, ignore=ignore)
            with self.lock:
                bot = {**(old or {}), **meta, "entry": entry, "stopped": False,
                       "port": old["port"] if old else self.free_port()}
                self.state["bots"][bot_id] = bot
                self.save()
            self.install(folder)
            proc = self.start(bot_id)
            time.sleep(START_WAIT)
            ok = proc.poll() is None
        finally:
            if ok:
                shutil.rmtree(backup, ignore_errors=True)
            else:
                self.stop(bot_id)
                if old and backup.exists():
                    if (folder / "bot.log").exists():
                        shutil.copy(folder / "bot.log", backup / "bot.log")
                    shutil.rmtree(folder)
                    backup.rename(folder)
                    self.state["bots"][bot_id] = old
                    self.save()
                    if not old.get("stopped"):
                        self.start(bot_id)
                elif bot_id in self.state["bots"]:
                    self.state["bots"][bot_id]["stopped"] = True
                    self.save()
        return ok

    def install(self, folder: Path) -> None:
        with open(folder / "bot.log", "ab") as log:
            def run(*cmd: str) -> None:
                try:
                    subprocess.run(cmd, cwd=folder, stdout=log, stderr=log, check=True, timeout=600,
                                   env=self.clean_env())
                except FileNotFoundError:
                    raise ValueError(f"{cmd[0]} غير مثبت على السيرفر.") from None
                except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                    raise ValueError("فشل تثبيت المكتبات، التفاصيل في اللوق.") from None

            if (folder / "requirements.txt").is_file():
                python = self.venv_python(folder)
                if not python.exists():
                    run(sys.executable, "-m", "venv", "--system-site-packages", ".venv")
                run(str(python), "-m", "pip", "install", "-r", "requirements.txt")

            js = [p for p in folder.glob("*.js")] + [p for p in folder.glob("src/*.js")]
            package = folder / "package.json"
            if js and not package.exists():
                esm = any(re.search(r"^\s*import\s", p.read_text("utf-8", "ignore"), re.M) for p in js)
                config = {"dependencies": {"discord.js": "^14", "dotenv": "^16"}}
                if esm:
                    config["type"] = "module"
                package.write_text(json.dumps(config), "utf-8")
            if package.is_file():
                npm = shutil.which("npm") or "npm"
                run(npm, "install", "--omit=dev", "--no-audit", "--no-fund")

    # ---------- التشغيل ----------
    @staticmethod
    def venv_python(folder: Path) -> Path:
        return folder / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")

    @staticmethod
    def clean_env() -> dict[str, str]:
        # ما نمرر أسرار بوت الاستضافة للبوتات المرفوعة
        return {k: v for k, v in os.environ.items() if k not in ("HOST_TOKEN", "OWNER_IDS", "BACKUP_KEY")}

    def start(self, bot_id: str) -> subprocess.Popen:
        with self.lock:
            proc = self.procs.get(bot_id)
            if proc and proc.poll() is None:
                return proc
            bot = self.state["bots"][bot_id]
            folder = BOTS / bot_id
            entry = self.find_entry(folder, bot.get("entry", ""))
            if not entry:
                raise ValueError("الملف الرئيسي مفقود.")
            env = self.clean_env()
            env.update(DISCORD_TOKEN=bot["token"], TOKEN=bot["token"], PORT=str(bot["port"]),
                       DASHBOARD_PORT=str(bot["port"]), PYTHONUNBUFFERED="1")
            if bot.get("guild"):
                env.update(DEV_GUILD_ID=str(bot["guild"]), GUILD_ID=str(bot["guild"]))
            if entry.suffix == ".py":
                python = self.venv_python(folder)
                runner = str(python) if python.exists() else sys.executable
            else:
                runner = shutil.which("node")
                if not runner:
                    raise ValueError("Node.js غير مثبت على السيرفر.")
            with open(folder / "bot.log", "ab") as log:
                log.write(f"\n===== تشغيل {time.strftime('%Y-%m-%d %H:%M:%S')} =====\n".encode())
                log.flush()
                proc = subprocess.Popen([runner, str(entry)], cwd=folder, env=env, stdout=log,
                                        stderr=subprocess.STDOUT, start_new_session=True)
            self.procs[bot_id] = proc
            bot["stopped"] = False
            self.save()
            return proc

    def stop(self, bot_id: str, remember: bool = False) -> None:
        proc = self.procs.pop(bot_id, None)
        if proc and proc.poll() is None:
            self._signal(proc, signal.SIGTERM)
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self._signal(proc, getattr(signal, "SIGKILL", signal.SIGTERM))
                proc.wait(timeout=5)
        if remember and bot_id in self.state["bots"]:
            self.state["bots"][bot_id]["stopped"] = True
            self.save()

    @staticmethod
    def _signal(proc: subprocess.Popen, sig: int) -> None:
        # يوقف البوت مع أي عمليات فرعية فتحها
        try:
            if os.name == "posix":
                os.killpg(proc.pid, sig)
            else:
                proc.kill()
        except ProcessLookupError:
            pass

    def restart(self, bot_id: str) -> bool:
        self.stop(bot_id)
        proc = self.start(bot_id)
        time.sleep(START_WAIT)
        return proc.poll() is None

    def is_running(self, bot_id: str) -> bool:
        proc = self.procs.get(bot_id)
        return bool(proc and proc.poll() is None)

    def status(self, bot_id: str) -> str:
        if self.is_running(bot_id):
            return "🟢 شغال"
        proc = self.procs.get(bot_id)
        if proc:
            return f"🔴 تعطل (رمز {proc.returncode})"
        return "⚫ طافي"

    def read_log(self, bot_id: str) -> str:
        path = BOTS / bot_id / "bot.log"
        if not path.exists():
            return ""
        with open(path, "rb") as f:
            f.seek(max(0, path.stat().st_size - 50 * 1024 * 1024))
            text = f.read().decode("utf-8", "replace")
        for bot in self.state["bots"].values():  # ما نطلع التوكنات في اللوق
            text = text.replace(bot["token"], "[TOKEN]")
        return text

    def remove(self, bot_id: str) -> None:
        self.stop(bot_id)
        self.state["bots"].pop(bot_id, None)
        self.save()
