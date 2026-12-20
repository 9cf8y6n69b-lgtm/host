"""إعدادات البوت. القيم تنقرأ من ملف .env أو من متغيرات البيئة."""
from __future__ import annotations

import os
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # python-dotenv اختياري
    load_dotenv = None

BASE_DIR = Path(__file__).resolve().parent
if load_dotenv:
    load_dotenv(BASE_DIR / ".env")


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return default


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


TOKEN = os.getenv("DISCORD_TOKEN", "").strip()

# لو حطيت آيدي سيرفر، الأوامر تتسجل فيه فوراً (مفيد للتجربة). فاضي = عالمي.
DEV_GUILD_ID = _int("DEV_GUILD_ID", 0)

# آيديات إضافية يسمح لها بأمر /status (مالك التطبيق مسموح دائماً)
OWNER_IDS = {int(x) for x in os.getenv("OWNER_IDS", "").replace(",", " ").split() if x.isdigit()}

COOLDOWN_SECONDS = _int("COOLDOWN_SECONDS", 30)     # كولداون لكل عضو (الإداريين مستثنين)
MAX_IMAGE_MB = _int("MAX_IMAGE_MB", 10)             # أقصى حجم للصورة المرفوعة
PENDING_SECONDS = _int("PENDING_SECONDS", 120)      # مهلة انتظار الصورة الثانية
SESSION_DAYS = _int("SESSION_DAYS", 30)             # كم يوم نحتفظ بالصور الأصلية
EPHEMERAL_TTL = _int("EPHEMERAL_TTL", 300)          # حذف الرسائل المخفية تلقائياً (ثواني)
OWNER_CAN_DELETE = _bool("OWNER_CAN_DELETE", True)  # صاحب الصورة يقدر يحذفها؟ (False = إداريين فقط)

# حالة البوت الافتراضية (تتغير بأمر /status)
DEFAULT_STATUS_TYPE = os.getenv("STATUS_TYPE", "streaming")
DEFAULT_STATUS_TEXT = os.getenv("STATUS_TEXT", "Noir Shine at Stars")
DEFAULT_STREAM_URL = os.getenv("STREAM_URL", "https://www.twitch.tv/discord")

DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "noir.db"
SESSIONS_DIR = DATA_DIR / "sessions"
LINES_DIR = DATA_DIR / "lines"
ASSETS_DIR = BASE_DIR / "assets"
EMOJI_DIR = ASSETS_DIR / "emojis"
CARD_PATH = ASSETS_DIR / "card.png"


def ensure_dirs() -> None:
    for d in (DATA_DIR, SESSIONS_DIR, LINES_DIR):
        d.mkdir(parents=True, exist_ok=True)
