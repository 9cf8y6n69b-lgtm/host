"""قاعدة البيانات (SQLite) مع كاش في الذاكرة عشان الرسائل ما تسبب استعلامات."""
from __future__ import annotations

import asyncio
import json
import time

import aiosqlite

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS guild_cfg (
    guild_id INTEGER PRIMARY KEY,
    line_file TEXT,
    log_channel INTEGER,
    ignored_roles TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS avatar_channels (
    channel_id INTEGER PRIMARY KEY,
    guild_id INTEGER NOT NULL,
    delete_original INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS react_channels (
    channel_id INTEGER NOT NULL,
    guild_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT 'all',
    PRIMARY KEY (channel_id, emoji)
);
CREATE TABLE IF NOT EXISTS line_channels (
    channel_id INTEGER PRIMARY KEY,
    guild_id INTEGER NOT NULL,
    mode TEXT NOT NULL DEFAULT 'bot'
);
CREATE TABLE IF NOT EXISTS sessions (
    message_id INTEGER PRIMARY KEY,
    channel_id INTEGER NOT NULL,
    guild_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at REAL NOT NULL,
    avatar_first INTEGER NOT NULL DEFAULT 1,
    file1 TEXT NOT NULL,
    file2 TEXT NOT NULL,
    name1 TEXT NOT NULL,
    name2 TEXT NOT NULL
);
"""

GUILD_DEFAULTS = {"line_file": None, "log_channel": None, "ignored_roles": []}


class Store:
    def __init__(self, path) -> None:
        self.path = str(path)
        self.db: aiosqlite.Connection | None = None
        self._lock = asyncio.Lock()
        # كاش
        self.avatar: dict[int, dict] = {}       # channel_id -> {guild_id, delete_original}
        self.react: dict[int, list[dict]] = {}  # channel_id -> [{emoji, target}]
        self.line: dict[int, dict] = {}         # channel_id -> {guild_id, mode(bot|all)}
        self._guilds: dict[int, dict] = {}

    # ------------------------------------------------------------------ core
    async def start(self) -> None:
        self.db = await aiosqlite.connect(self.path)
        self.db.row_factory = aiosqlite.Row
        await self.db.executescript(SCHEMA)
        await self.db.commit()
        await self._load()

    async def close(self) -> None:
        if self.db:
            await self.db.close()

    async def _run(self, sql: str, params=()) -> None:
        async with self._lock:
            await self.db.execute(sql, params)
            await self.db.commit()

    async def _all(self, sql: str, params=()) -> list[aiosqlite.Row]:
        async with self._lock:
            cur = await self.db.execute(sql, params)
            rows = await cur.fetchall()
            await cur.close()
            return rows

    async def _load(self) -> None:
        for r in await self._all("SELECT * FROM avatar_channels"):
            self.avatar[r["channel_id"]] = {"guild_id": r["guild_id"],
                                            "delete_original": bool(r["delete_original"])}
        for r in await self._all("SELECT * FROM react_channels"):
            self.react.setdefault(r["channel_id"], []).append(
                {"emoji": r["emoji"], "target": r["target"], "guild_id": r["guild_id"]})
        for r in await self._all("SELECT * FROM line_channels"):
            self.line[r["channel_id"]] = {"guild_id": r["guild_id"], "mode": r["mode"]}
        for r in await self._all("SELECT * FROM guild_cfg"):
            self._guilds[r["guild_id"]] = {
                "line_file": r["line_file"], "log_channel": r["log_channel"],
                "ignored_roles": json.loads(r["ignored_roles"] or "[]")}

    # -------------------------------------------------------------- settings
    async def get_setting(self, key: str, default=None):
        rows = await self._all("SELECT value FROM settings WHERE key = ?", (key,))
        return rows[0]["value"] if rows else default

    async def set_setting(self, key: str, value: str) -> None:
        await self._run("INSERT INTO settings(key, value) VALUES(?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, value))

    # ---------------------------------------------------------------- guilds
    def guild(self, guild_id: int) -> dict:
        return self._guilds.get(guild_id) or dict(GUILD_DEFAULTS, ignored_roles=[])

    async def _set_guild(self, guild_id: int, field: str, value) -> None:
        assert field in GUILD_DEFAULTS
        cfg = self._guilds.setdefault(guild_id, dict(GUILD_DEFAULTS, ignored_roles=[]))
        cfg[field] = value
        db_value = json.dumps(value) if field == "ignored_roles" else value
        await self._run("INSERT INTO guild_cfg(guild_id) VALUES(?) ON CONFLICT(guild_id) DO NOTHING",
                        (guild_id,))
        await self._run(f"UPDATE guild_cfg SET {field} = ? WHERE guild_id = ?", (db_value, guild_id))

    async def set_line_file(self, guild_id: int, filename: str | None) -> None:
        await self._set_guild(guild_id, "line_file", filename)

    async def set_log_channel(self, guild_id: int, channel_id: int | None) -> None:
        await self._set_guild(guild_id, "log_channel", channel_id)

    async def set_ignored_roles(self, guild_id: int, role_ids: list[int]) -> None:
        await self._set_guild(guild_id, "ignored_roles", list(role_ids))

    # --------------------------------------------------------- avatar rooms
    async def set_avatar_channels(self, guild_id: int, channel_ids, delete_original: bool | None = None) -> None:
        """يضيف/يحدّث رومات الافتار (لا يحذف غيرها)."""
        for cid in channel_ids:
            old = self.avatar.get(cid)
            do = bool(delete_original) if delete_original is not None else (old["delete_original"] if old else False)
            self.avatar[cid] = {"guild_id": guild_id, "delete_original": do}
            await self._run("INSERT INTO avatar_channels(channel_id, guild_id, delete_original) VALUES(?,?,?) "
                            "ON CONFLICT(channel_id) DO UPDATE SET delete_original = excluded.delete_original",
                            (cid, guild_id, int(do)))

    async def replace_avatar_channels(self, guild_id: int, channel_ids) -> None:
        keep = set(channel_ids)
        current = [c for c, v in self.avatar.items() if v["guild_id"] == guild_id]
        await self.remove_avatar_channels([c for c in current if c not in keep])
        await self.set_avatar_channels(guild_id, [c for c in keep if c not in self.avatar])

    async def remove_avatar_channels(self, channel_ids) -> None:
        for cid in channel_ids:
            self.avatar.pop(cid, None)
            await self._run("DELETE FROM avatar_channels WHERE channel_id = ?", (cid,))

    async def toggle_delete_original(self, guild_id: int) -> bool:
        chans = [c for c, v in self.avatar.items() if v["guild_id"] == guild_id]
        new = not all(self.avatar[c]["delete_original"] for c in chans) if chans else False
        for c in chans:
            self.avatar[c]["delete_original"] = new
            await self._run("UPDATE avatar_channels SET delete_original = ? WHERE channel_id = ?",
                            (int(new), c))
        return new

    def avatar_channels_of(self, guild_id: int) -> list[int]:
        return [c for c, v in self.avatar.items() if v["guild_id"] == guild_id]

    # ----------------------------------------------------------- auto react
    async def add_react(self, guild_id: int, channel_ids, emoji: str, target: str) -> None:
        for cid in channel_ids:
            lst = self.react.setdefault(cid, [])
            lst[:] = [x for x in lst if x["emoji"] != emoji]
            lst.append({"emoji": emoji, "target": target, "guild_id": guild_id})
            await self._run("INSERT INTO react_channels(channel_id, guild_id, emoji, target) VALUES(?,?,?,?) "
                            "ON CONFLICT(channel_id, emoji) DO UPDATE SET target = excluded.target",
                            (cid, guild_id, emoji, target))

    async def remove_react(self, channel_ids, emoji: str | None = None) -> None:
        for cid in channel_ids:
            if emoji is None:
                self.react.pop(cid, None)
                await self._run("DELETE FROM react_channels WHERE channel_id = ?", (cid,))
            else:
                lst = self.react.get(cid, [])
                lst[:] = [x for x in lst if x["emoji"] != emoji]
                if not lst:
                    self.react.pop(cid, None)
                await self._run("DELETE FROM react_channels WHERE channel_id = ? AND emoji = ?", (cid, emoji))

    def react_of(self, guild_id: int) -> dict[int, list[dict]]:
        return {c: v for c, v in self.react.items() if v and v[0]["guild_id"] == guild_id}

    # ------------------------------------------------------------ auto line
    async def add_line(self, guild_id: int, channel_ids, mode: str) -> None:
        for cid in channel_ids:
            self.line[cid] = {"guild_id": guild_id, "mode": mode}
            await self._run("INSERT INTO line_channels(channel_id, guild_id, mode) VALUES(?,?,?) "
                            "ON CONFLICT(channel_id) DO UPDATE SET mode = excluded.mode",
                            (cid, guild_id, mode))

    async def remove_line(self, channel_ids) -> None:
        for cid in channel_ids:
            self.line.pop(cid, None)
            await self._run("DELETE FROM line_channels WHERE channel_id = ?", (cid,))

    async def replace_line_channels(self, guild_id: int, channel_ids, mode: str) -> None:
        keep = set(channel_ids)
        rows = await self._all("SELECT channel_id FROM line_channels WHERE guild_id = ?", (guild_id,))
        await self.remove_line([r["channel_id"] for r in rows if r["channel_id"] not in keep])
        await self.add_line(guild_id, keep, mode)

    def line_of(self, guild_id: int) -> dict[int, str]:
        return {c: v["mode"] for c, v in self.line.items() if v["guild_id"] == guild_id}

    # -------------------------------------------------------------- sessions
    async def create_session(self, **kw) -> None:
        await self._run(
            "INSERT OR REPLACE INTO sessions(message_id, channel_id, guild_id, user_id, created_at, "
            "avatar_first, file1, file2, name1, name2) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (kw["message_id"], kw["channel_id"], kw["guild_id"], kw["user_id"], time.time(),
             int(kw["avatar_first"]), kw["file1"], kw["file2"], kw["name1"], kw["name2"]))

    async def get_session(self, message_id: int) -> dict | None:
        rows = await self._all("SELECT * FROM sessions WHERE message_id = ?", (message_id,))
        return dict(rows[0]) if rows else None

    async def set_session_swap(self, message_id: int, avatar_first: bool) -> None:
        await self._run("UPDATE sessions SET avatar_first = ? WHERE message_id = ?",
                        (int(avatar_first), message_id))

    async def delete_session(self, message_id: int) -> None:
        await self._run("DELETE FROM sessions WHERE message_id = ?", (message_id,))

    async def expired_sessions(self, older_than_ts: float) -> list[int]:
        rows = await self._all("SELECT message_id FROM sessions WHERE created_at < ?", (older_than_ts,))
        return [r["message_id"] for r in rows]
