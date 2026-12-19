"""Shared reply validation and durable deduplication, independent of delivery."""

import base64
import binascii
import json
import os
from pathlib import Path

from .pending import _safe


MAX_PHOTO_BYTES = 131072
JPEG_MAGIC = b"\xff\xd8\xff"


def _photo(field) -> bytes | None:
    """The JPEG bytes of a reply's photo field, or None if it isn't a valid one."""
    if not isinstance(field, dict) or field.get("mime") != "image/jpeg" or not isinstance(field.get("data"), str):
        return None
    try:
        data = base64.b64decode(field["data"], validate=True)
    except (binascii.Error, ValueError):
        return None
    if len(data) > MAX_PHOTO_BYTES or not data.startswith(JPEG_MAGIC):
        return None
    return data


def parse_reply(payload: bytes) -> dict | None:
    """A valid reply as {id, kind, text, photo}, or None. A reply whose photo is
    bad becomes {id, kind: "invalid"} so it can be answered "failed" rather than
    delivered without its photo."""
    try:
        message = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(message, dict):
        return None
    rid, kind, text = message.get("id"), message.get("kind"), message.get("text", "")
    if (not isinstance(rid, str) or not rid or len(rid) > 64
            or kind not in ("text", "stop", "cancel") or not isinstance(text, str)):
        return None
    photo = None
    if kind == "text" and "photo" in message:
        photo = _photo(message["photo"])
        if photo is None:
            return {"id": rid, "kind": "invalid"}
    if kind == "text" and not text.strip() and photo is None:
        return None
    return {"id": rid, "kind": kind, "text": text.strip(), "photo": photo}


class ReplyLedger:
    def __init__(self, state_dir: Path, sid: str):
        self.path = Path(state_dir) / f"{_safe(sid)}.replies"

    def seen(self) -> list[str]:
        try:
            return self.path.read_text().split()
        except FileNotFoundError:
            return []

    def mark(self, rid: str) -> None:
        ids = [value for value in self.seen() if value != rid][-31:] + [rid]
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(f"{self.path.name}.{os.getpid()}")
        temporary.write_text("\n".join(ids) + "\n")
        os.replace(temporary, self.path)
