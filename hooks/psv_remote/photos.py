"""Photos sent from the Vita camera: saved where the agent can open them.

A reply may carry a JPEG; it is written to PHOTO_DIR when the reply is
delivered, and files older than a day are removed whenever a new one is saved.
"""

import os
import re
import time
from pathlib import Path

from .pending import _safe

PHOTO_DIR = Path.home() / ".cache" / "psv-agent-remote" / "photos"
KEEP_S = 24 * 3600


def save(sid: str, rid: str, data: bytes, directory: Path = PHOTO_DIR, now: float | None = None) -> Path:
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    now = time.time() if now is None else now
    for old in directory.glob("*.jpg"):
        try:
            if now - old.stat().st_mtime > KEEP_S:
                old.unlink()
        except OSError:
            pass  # another process got there first
    path = (directory / f"{_safe(sid)}-{_safe(rid)}.jpg").resolve()
    temporary = path.with_name(f"{path.name}.{os.getpid()}")
    temporary.write_bytes(data)
    os.replace(temporary, path)
    return path


def claude_line(path: Path) -> str:
    return f"[Photo from the PS Vita camera: {path} — view it with the Read tool]"


def turn_text(text: str) -> str:
    """The user's words as the conversation shows them, marked as carrying a photo."""
    return f"{text} [photo]" if text else "[photo]"


_LINE = re.compile(r"\s*\[Photo from the PS Vita camera: .*? — view it with the Read tool\]\s*$")


def strip_claude_line(text: str) -> str:
    """The user's words with the photo line swapped for the turn marker."""
    stripped = _LINE.sub("", text)
    return turn_text(stripped.strip()) if stripped != text else text
