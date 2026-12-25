"""النسخ الاحتياطي والاسترجاع: البوتات المستضافة وملفاتها فقط (مشفّر)."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import shutil
import tempfile
import zipfile
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from manager import BOTS, Manager

SKIP_DIRS = {"node_modules", ".venv", "__pycache__"}
MAGIC = b"NHB1"


def _cipher(salt: bytes) -> Fernet:
    key = os.getenv("BACKUP_KEY", "").strip()
    if len(key) < 8:
        raise ValueError("حط BACKUP_KEY في host.env (8 خانات أو أكثر) وأعد تشغيل الاستضافة.")
    raw = hashlib.scrypt(key.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return Fernet(base64.urlsafe_b64encode(raw))


def check_key() -> None:
    _cipher(b"0" * 16)


def add_bot(z: zipfile.ZipFile, bot_id: str) -> None:
    folder = BOTS / bot_id
    for root, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            path = Path(root) / name
            if name == "bot.log" or path.is_symlink() or not path.is_file():
                continue
            z.write(path, f"bots/{bot_id}/{path.relative_to(folder).as_posix()}")


def seal(data: bytes) -> bytes:
    salt = os.urandom(16)
    return MAGIC + salt + _cipher(salt).encrypt(data)


def open_sealed(blob: bytes) -> zipfile.ZipFile:
    if blob[:4] != MAGIC:
        raise ValueError("هذا مو ملف نسخة احتياطية، أو الأجزاء ناقصة.")
    try:
        data = _cipher(blob[4:20]).decrypt(blob[20:])
    except InvalidToken:
        raise ValueError("BACKUP_KEY غلط، أو الملف ناقص أو تالف.") from None
    return zipfile.ZipFile(io.BytesIO(data))


def restore_bot(m: Manager, z: zipfile.ZipFile, bot_id: str, info: dict) -> bool:
    """يرجّع بوت واحد بملفاته ويشغله. يرجع False لو ما اشتغل."""
    if not bot_id.isdigit():
        raise ValueError("النسخة فيها آيدي غير صالح.")
    prefix = f"bots/{bot_id}/"
    names = [n for n in z.namelist() if n.startswith(prefix)]
    if not names:
        raise ValueError("ملفات البوت غير موجودة في النسخة.")
    with tempfile.TemporaryDirectory(dir=BOTS.parent) as tmp:
        z.extractall(tmp, names)
        m.stop(bot_id)
        shutil.rmtree(BOTS / bot_id, ignore_errors=True)
        shutil.move(str(Path(tmp) / "bots" / bot_id), str(BOTS / bot_id))
    with m.lock:
        old = m.state["bots"].get(bot_id)
        used = {b["port"] for k, b in m.state["bots"].items() if k != bot_id}
        port = old["port"] if old else info["port"]
        if port in used:
            port = m.free_port()
        m.state["bots"][bot_id] = {**info, "port": port}
        m.save()
    m.install(BOTS / bot_id)
    if info.get("stopped"):
        return True
    return m.restart(bot_id)
