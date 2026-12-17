import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import service  # noqa: E402


class Runner:
    def __init__(self):
        self.calls = []

    def __call__(self, argv, check=True):
        self.calls.append((argv, check))
        return 0


@pytest.fixture
def python(tmp_path):
    p = tmp_path / "venv" / "bin" / "python"
    p.parent.mkdir(parents=True)
    p.write_text("")
    return p


def test_default_command_matches_the_extension(python):
    cmd = service.manager_command(python, [])
    assert cmd[0] == str(python)
    assert cmd[1].endswith("hooks/psv_codex.py")
    assert cmd[2:] == ["watch", "--experimental-ipc"]


def test_watch_args_replace_the_default(python):
    cmd = service.manager_command(python, ["--app-server-socket", "/s.sock"])
    assert cmd[2:] == ["watch", "--app-server-socket", "/s.sock"]


def test_mac_install_writes_launch_agent_and_loads_it(tmp_path, python):
    run = Runner()
    path = service.install("darwin", tmp_path, 501, python, [], "/opt/homebrew/bin:/usr/bin", run=run)
    assert path == tmp_path / "Library/LaunchAgents/psv-agent-remote.manager.plist"
    plist = plistlib.loads(path.read_bytes())
    assert plist["Label"] == "psv-agent-remote.manager"
    assert plist["ProgramArguments"][2:] == ["watch", "--experimental-ipc"]
    assert plist["KeepAlive"] == {"SuccessfulExit": False}  # a clean stop stays stopped
    assert plist["RunAtLoad"] is True
    assert plist["EnvironmentVariables"]["PATH"] == "/opt/homebrew/bin:/usr/bin"
    assert plist["StandardErrorPath"] == str(tmp_path / ".cache/psv-agent-remote/service.log")
    assert (tmp_path / ".cache/psv-agent-remote").is_dir()
    assert run.calls == [
        (["launchctl", "bootout", "gui/501/psv-agent-remote.manager"], False),
        (["launchctl", "bootstrap", "gui/501", str(path)], True),
    ]


def test_linux_install_writes_user_unit_and_starts_it(tmp_path, python):
    run = Runner()
    path = service.install("linux", tmp_path, 1000, python, [], "/usr/bin:/bin", run=run)
    assert path == tmp_path / ".config/systemd/user/psv-agent-remote.service"
    unit = path.read_text()
    assert f'ExecStart="{python}" "' in unit and '"watch" "--experimental-ipc"' in unit
    assert "Restart=on-failure" in unit
    assert 'Environment="PATH=/usr/bin:/bin"' in unit
    assert "WantedBy=default.target" in unit
    assert f"WorkingDirectory={service.ROOT}\n" in unit  # a path setting takes no quotes
    assert [argv for argv, _ in run.calls] == [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "psv-agent-remote.service"],
        ["systemctl", "--user", "restart", "psv-agent-remote.service"],
    ]


def test_systemd_quoting():
    assert service._systemd_quote('a b"c\\d') == '"a b\\"c\\\\d"'
    assert service._systemd_quote("50%$x") == '"50%%$$x"'
    assert service._systemd_quote("PATH=/a%$b", exec_word=False) == '"PATH=/a%%$b"'
    assert service._systemd_path("/srv/my dir/50%") == "/srv/my dir/50%%"


@pytest.mark.skipif(not shutil.which("systemd-analyze"), reason="needs systemd")
def test_unit_passes_systemd_analyze(tmp_path, python):
    path = service.install("linux", tmp_path, 1000, python, [], "/usr/bin:/bin", run=Runner())
    result = subprocess.run(["systemd-analyze", "--user", "verify", str(path)], capture_output=True, text=True)
    assert "bad" not in result.stderr.lower() and "invalid" not in result.stderr.lower(), result.stderr


def test_dry_run_writes_nothing(tmp_path, python, capsys):
    run = Runner()
    path = service.install("linux", tmp_path, 1000, python, [], "/usr/bin", dry_run=True, run=run)
    assert not path.exists() and run.calls == []
    out = capsys.readouterr().out
    assert "ExecStart=" in out and "$ systemctl --user restart psv-agent-remote.service" in out


def test_install_needs_the_venv(tmp_path):
    with pytest.raises(SystemExit, match="not found"):
        service.install("darwin", tmp_path, 501, tmp_path / "missing", [], "/usr/bin", run=Runner())


@pytest.mark.parametrize("platform", ["darwin", "linux"])
def test_uninstall_stops_and_removes(tmp_path, python, platform):
    path = service.install(platform, tmp_path, 501, python, [], "/usr/bin", run=Runner())
    run = Runner()
    service.uninstall(platform, tmp_path, 501, run=run)
    assert not path.exists()
    assert all(check is False for _, check in run.calls)
    first = run.calls[0][0]
    assert first[:2] == (["launchctl", "bootout"] if platform == "darwin" else ["systemctl", "--user"])


def test_uninstall_when_not_installed(tmp_path):
    service.uninstall("linux", tmp_path, 1000, run=Runner())  # no error


def test_path_env_is_fixed_plus_found_tools(tmp_path):
    found = {"whisper-cli": "/opt/whisper/bin/whisper-cli", "codex": "/usr/local/bin/codex"}
    path = service.service_path_env(tmp_path, which=found.get).split(":")
    assert path[0] == "/opt/whisper/bin"
    assert str(tmp_path / ".local/bin") in path and "/usr/bin" in path
    assert len(path) == len(set(path))
    assert service.service_path_env(tmp_path, which=lambda _: None).split(":")[0] == str(tmp_path / ".local/bin")
