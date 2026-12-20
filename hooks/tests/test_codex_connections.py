from copy import deepcopy

import pytest

from psv_remote.codex_connections import AppServer, FrontendIPC
from psv_remote.rpc import NativeError, RpcError
from psv_remote.codex_state import Replica
from test_codex_adapter import approval, state


class Peer:
    def __init__(self, events=()):
        self.events = list(events)
        self.calls = []

    def drain(self):
        events, self.events = self.events, []
        return events

    def call(self, message):
        self.calls.append(message)
        if message["method"] == "thread/read":
            return {"thread": {"cwd": "/test", "status": {"type": "active"}}}
        if message["method"] == "thread/turns/list":
            return {"data": [{"id": "turn", "status": "inProgress", "items": []}]}
        raise AssertionError(message)


def app(events=()):
    native = AppServer.__new__(AppServer)
    native.peer, native.thread_id = Peer(events), "native"
    native.requests, native.metadata, native.state, native.last_fetch = {}, {}, {}, 0
    return native


def test_app_server_filters_native_requests_by_exact_thread_and_resolution():
    request = approval()
    foreign = deepcopy(request)
    foreign["id"], foreign["params"]["threadId"] = "foreign", "elsewhere"
    native = app([foreign, request])
    assert native.snapshot()["requests"] == [request]
    native.peer.events = [{"method": "serverRequest/resolved", "params": {
        "threadId": "native", "requestId": request["id"]}}]
    assert native.snapshot()["requests"] == []


def test_app_server_revalidates_pending_request_before_answering():
    native = app()
    with pytest.raises(RpcError):
        native.respond(approval(), {"decision": "accept"})
    assert all(call["method"] in ("thread/read", "thread/turns/list") for call in native.peer.calls)


def test_app_server_does_not_interrupt_a_different_turn():
    native = app()
    assert native.stop("previous-turn") is None
    assert all(call["method"] != "turn/interrupt" for call in native.peer.calls)


def frontend(events):
    native = FrontendIPC.__new__(FrontendIPC)
    native.thread_id, native.owner = "native", "owner"
    native.peer = Peer(events)
    native.replica = Replica("native")
    native.replica.apply({"type": "snapshot", "revision": 1, "conversationState": state()})
    return native


@pytest.mark.parametrize("source,host,thread", [
    ("foreign", "local", "native"), ("owner", "other-host", "native"),
    ("owner", "local", "other-thread")])
def test_frontend_ignores_state_from_other_owner_host_or_thread(source, host, thread):
    native = frontend([{"method": "thread-stream-state-changed", "sourceClientId": source,
                        "version": 999, "params": {"hostId": host, "conversationId": thread}}])
    assert native.snapshot()["id"] == "native"


def test_frontend_disables_controls_when_stream_version_changes():
    native = frontend([{"method": "thread-stream-state-changed", "sourceClientId": "owner",
                        "version": 12, "params": {"hostId": "local", "conversationId": "native"}}])
    with pytest.raises(NativeError):
        native.snapshot()


from pathlib import Path


def idle_state():
    return state(status="completed")


def test_app_server_start_sends_local_image_after_text(monkeypatch):
    native = app()
    calls = []
    monkeypatch.setattr(native, "snapshot", lambda force=False: idle_state())
    monkeypatch.setattr(native, "_call", lambda method, params: calls.append((method, params)) or {"turn": {"id": "t"}})
    native.start("look", "psv-1", image=Path("/p.jpg"))
    assert calls[0][1]["input"] == [{"type": "text", "text": "look"}, {"type": "localImage", "path": "/p.jpg"}]
    calls.clear()
    native.start("look", "psv-2")
    assert calls[0][1]["input"] == [{"type": "text", "text": "look"}]
    calls.clear()
    native.start("", "psv-3", image=Path("/p.jpg"))
    assert calls[0][1]["input"] == [{"type": "localImage", "path": "/p.jpg"}]


def test_frontend_start_sends_local_image_after_text(monkeypatch):
    native = frontend([])
    calls = []
    monkeypatch.setattr(native, "snapshot", lambda: idle_state())
    monkeypatch.setattr(native, "_call", lambda method, params, timeout=5: calls.append((method, params)) or
                        {"result": {"result": {"turn": {"id": "t"}}}})
    native.start("look", "psv-1", image=Path("/p.jpg"))
    request = calls[0][1]["turnStart"]["request"]
    assert request["input"] == [{"type": "text", "text": "look", "text_elements": []},
                                {"type": "localImage", "path": "/p.jpg"}]


def test_fresh_app_server_can_list_thread_before_rollout_exists(monkeypatch):
    from psv_remote.codex_connections import AppServerClient

    peer = Peer()
    monkeypatch.setattr(AppServerClient, "__init__", lambda self, path: setattr(self, "peer", peer))
    monkeypatch.setattr(AppServer, "loaded", lambda self: ["native"])
    calls = []
    original = AppServerClient._call

    def call(self, method, params):
        if method != "thread/resume":
            return original(self, method, params)
        calls.append(params["threadId"])
        if len(calls) == 1:
            raise RpcError("no rollout found for thread id native")
        return {}

    monkeypatch.setattr(AppServer, "_call", call)
    assert AppServer("test.sock", "native").state["id"] == "native"
    assert calls == ["native", "native"]
