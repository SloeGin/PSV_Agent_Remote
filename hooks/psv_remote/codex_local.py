"""Status-only fallback for local Codex runtimes without a control socket."""

import fcntl
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path

from .codex_discovery import Route, candidates
from .rpc import NativeError


def writer_active(database, sid):
    if not sid or Path(sid).name != sid:
        return False
    path = database.parent / "thread-writer-locks" / (sid + ".lock")
    try:
        with path.open("rb") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
    except OSError:
        pass
    return False  # stale lock file, missing file or unsupported filesystem


class LocalDiscovery:
    def __init__(self, database, cwd=None):
        self.database, self.cwd = database, cwd

    def scan(self):
        directory = self.database.parent / "thread-writer-locks"
        if not directory.is_dir():
            return []
        present = {p.stem for p in directory.glob("*.lock")}
        return [Route("local", self.database, sid) for sid in candidates(self.database, self.cwd)
                if sid in present and writer_active(self.database, sid)]

    def close(self):
        pass


class LocalStatus:
    client = "read-only"

    def __init__(self, database, sid):
        if not writer_active(database, sid):
            raise NativeError("No active Codex writer")
        self.database, self.sid = database, sid
        with closing(sqlite3.connect(database.absolute().as_uri() + "?mode=ro", uri=True)) as db:
            row = db.execute("SELECT cwd, rollout_path FROM threads WHERE id=? AND archived=0 "
                             "AND source IN ('cli','vscode')", (sid,)).fetchone()
        if not row:
            raise NativeError("Missing interactive Codex thread")
        self.cwd, path = row
        self.path = Path(path).resolve()
        if not self.path.is_relative_to((database.parent / "sessions").resolve()) or not self.path.is_file():
            raise NativeError("Invalid Codex session path")
        self.offset, self.active = 0, False

    def snapshot(self):
        if not writer_active(self.database, self.sid):
            raise NativeError("Codex writer closed")
        # Only extract lifecycle markers. Never send transcript text over MQTT.
        with self.path.open("rb") as stream:
            if os.fstat(stream.fileno()).st_size < self.offset:
                self.offset, self.active = 0, False
            stream.seek(self.offset)
            for line in stream:
                if not line.endswith(b"\n"):
                    break  # retry an incomplete write on the next tick
                self.offset += len(line)
                if b'"event_msg"' not in line or not any(
                        marker in line for marker in (b'"task_started"', b'"task_complete"', b'"turn_aborted"')):
                    continue
                try:
                    record = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(record, dict) or record.get("type") != "event_msg":
                    continue
                payload = record.get("payload")
                event = payload.get("type") if isinstance(payload, dict) else None
                if event == "task_started":
                    self.active = True
                elif event in ("task_complete", "turn_aborted"):
                    self.active = False
        return {"id": self.sid, "cwd": self.cwd,
                "threadRuntimeStatus": {"type": "active" if self.active else "idle"}}

    def close(self):
        pass
