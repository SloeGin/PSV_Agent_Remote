"""Every character the app writes itself must be in its fonts: a missing one is drawn as a cross or a box."""

import re
import struct
import sys
from pathlib import Path

VITA = Path(__file__).resolve().parent.parent


def characters(font: Path) -> set[int]:
    d, found = font.read_bytes(), set()
    for i in range(struct.unpack(">H", d[4:6])[0]):
        tag, _, at, _ = struct.unpack(">4sIII", d[12 + 16 * i : 28 + 16 * i])
        if tag != b"cmap":
            continue
        for k in range(struct.unpack(">H", d[at + 2 : at + 4])[0]):
            t = at + struct.unpack(">I", d[at + 8 + 8 * k : at + 12 + 8 * k])[0]
            kind = struct.unpack(">H", d[t : t + 2])[0]
            if kind == 12:
                for g in range(struct.unpack(">I", d[t + 12 : t + 16])[0]):
                    a, b, _ = struct.unpack(">III", d[t + 16 + 12 * g : t + 28 + 12 * g])
                    found.update(range(a, b + 1))
            if kind == 4:
                n = struct.unpack(">H", d[t + 6 : t + 8])[0] // 2
                ends = struct.unpack(f">{n}H", d[t + 14 : t + 14 + 2 * n])
                starts = struct.unpack(f">{n}H", d[t + 16 + 2 * n : t + 16 + 4 * n])
                for a, b in zip(starts, ends):
                    found.update(range(a, b + 1))
    return found


have = set().union(*(characters(f) for f in (VITA / "assets").glob("*.[ot]tf")))
# comments, strings and character constants, whichever begins first
TOKEN = re.compile(r'/\*.*?\*/|//[^\n]*|"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'', re.S)
bad = [f"{f.name}: {c!r} in {m}" for f in sorted((VITA / "src").glob("*.[ch]")) for m in TOKEN.findall(f.read_text()) if m[0] == '"' for c in m if ord(c) > 126 and ord(c) not in have]
print("\n".join(bad) or "glyphs: ok")
sys.exit(bool(bad))
