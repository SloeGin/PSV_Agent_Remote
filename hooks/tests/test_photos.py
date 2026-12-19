import base64
import json
import os
import time

from psv_remote import photos
from psv_remote.replies import parse_reply

JPEG = b"\xff\xd8\xff\xe0" + b"x" * 60


def reply(photo=None, text="look", rid="r1"):
    msg = {"id": rid, "kind": "text", "text": text}
    if photo is not None:
        msg["photo"] = photo
    return json.dumps(msg).encode()


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def test_valid_photo_is_returned():
    msg = parse_reply(reply({"mime": "image/jpeg", "data": b64(JPEG)}))
    assert msg["kind"] == "text" and msg["photo"] == JPEG and msg["text"] == "look"


def test_no_photo_is_none():
    assert parse_reply(reply())["photo"] is None


def test_photo_allows_empty_text():
    msg = parse_reply(reply({"mime": "image/jpeg", "data": b64(JPEG)}, text=""))
    assert msg["kind"] == "text" and msg["text"] == "" and msg["photo"] == JPEG
    assert parse_reply(reply(text="")) is None  # still rejected without a photo


def test_bad_photos_are_invalid():
    for photo in ({"mime": "image/png", "data": b64(JPEG)},
                  {"mime": "image/jpeg", "data": "!!not base64!!"},
                  {"mime": "image/jpeg", "data": b64(b"GIF89a....")},
                  {"mime": "image/jpeg", "data": b64(b"\xff\xd8\xff" + b"x" * 131072)},
                  "a string"):
        msg = parse_reply(reply(photo))
        assert msg == {"id": "r1", "kind": "invalid"}, photo


def test_save_writes_and_prunes(tmp_path):
    old = tmp_path / "old.jpg"
    old.write_bytes(b"x")
    recent = tmp_path / "recent.jpg"
    recent.write_bytes(b"x")
    now = time.time()
    os.utime(old, (now - 25 * 3600, now - 25 * 3600))
    os.utime(recent, (now - 23 * 3600, now - 23 * 3600))
    path = photos.save("claude/a b", "r1", JPEG, directory=tmp_path, now=now)
    assert path.is_absolute() and path.parent == tmp_path
    assert path.read_bytes() == JPEG and path.name.endswith("-r1.jpg") and "/" not in path.name[:-7]
    assert not old.exists() and recent.exists()


def test_claude_line(tmp_path):
    p = tmp_path / "x.jpg"
    assert photos.claude_line(p) == f"[Photo from the PS Vita camera: {p} — view it with the Read tool]"
