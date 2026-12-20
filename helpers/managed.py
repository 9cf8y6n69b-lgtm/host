"""
مساعد يربط بوتك (discord.py) بلوحة الإدارة:
  - يطبق الحالة المحفوظة عند التشغيل
  - يستقبل تغيير الحالة (بث / لعب / ...) مباشرة بدون إعادة تشغيل

الاستخدام داخل ملف البوت قبل bot.run:
    import managed
    managed.attach(bot)
"""
import asyncio
import json
import os
import sys
import threading
import time

import discord

_STATUS = {
    "online": discord.Status.online,
    "idle": discord.Status.idle,
    "dnd": discord.Status.dnd,
    "invisible": discord.Status.invisible,
}

_TYPES = {
    "playing": discord.ActivityType.playing,
    "watching": discord.ActivityType.watching,
    "listening": discord.ActivityType.listening,
    "competing": discord.ActivityType.competing,
}


def _build(p):
    status = _STATUS.get(p.get("status", "online"), discord.Status.online)
    kind, name = p.get("activityType"), p.get("name")
    activity = None
    if kind and name:
        if kind == "streaming":
            url = p.get("url")
            if url:
                activity = discord.Streaming(name=name, url=url)
            else:
                activity = discord.Activity(type=discord.ActivityType.streaming, name=name)
        else:
            activity = discord.Activity(type=_TYPES.get(kind, discord.ActivityType.playing), name=name)
    return status, activity


def attach(bot):
    if getattr(bot, "_managed_attached", False):
        return
    bot._managed_attached = True
    try:
        current = json.loads(os.environ.get("BOT_PRESENCE") or "{}")
    except Exception:
        current = {}
    state = {"presence": current}

    def schedule():
        if not state["presence"].get("status"):
            return  # لا نغيّر شيئاً إن لم تُضبط حالة من اللوحة
        status, activity = _build(state["presence"])
        asyncio.run_coroutine_threadsafe(
            bot.change_presence(status=status, activity=activity), bot.loop
        )

    def worker():
        while not bot.is_ready():
            time.sleep(1)
        schedule()
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "presence":
                state["presence"] = msg
                schedule()

    threading.Thread(target=worker, daemon=True).start()
