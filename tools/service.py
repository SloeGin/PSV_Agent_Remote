"""Run the bridge manager as a login service, so it works without VS Code.

    hooks/.venv/bin/python tools/service.py install [--dry-run] [-- WATCH_ARGS...]
    hooks/.venv/bin/python tools/service.py status
    hooks/.venv/bin/python tools/service.py uninstall

The manager is `hooks/psv_codex.py watch`: Codex bridges and the voice
transcriber, the same process the VS Code extension starts. On macOS it becomes a
LaunchAgent, on Linux a systemd user service. It starts at login and is restarted
if it fails; it stays stopped after a clean exit, such as VS Code replacing it.

WATCH_ARGS replace the default `--experimental-ipc`, for example
`-- --app-server-socket /abs/path/control.sock --no-voice`. Keep them the same as
the extension's settings and VS Code reuses this manager instead of starting one.
Claude Code needs none of this (its hooks start themselves), and Kiro sessions are
started per folder with hooks/psv_kiro.py.
"""

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "psv-agent-remote"
LABEL = f"{NAME}.manager"  # launchd label
UNIT = f"{NAME}.service"   # systemd user unit
DEFAULT_ARGS = ["--experimental-ipc"]
RESTART_S = 30  # between failed starts, e.g. while a VS Code-started manager holds the lock


def service_path_env(home: Path, which=shutil.which) -> str:
    """A fixed PATH for the service, not the installing shell's: standard places, plus
    wherever whisper-cli and codex live now."""
    dirs = [str(Path(found).parent) for found in map(which, ("whisper-cli", "codex")) if found]
    dirs += [str(home / ".local" / "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin",
             "/usr/sbin", "/sbin"]
    return ":".join(dict.fromkeys(dirs))


def manager_command(python: Path, watch_args: list[str]) -> list[str]:
    return [str(python), str(ROOT / "hooks" / "psv_codex.py"), "watch", *(watch_args or DEFAULT_ARGS)]


def service_path(platform: str, home: Path) -> Path:
    if platform == "darwin":
        return home / "Library" / "LaunchAgents" / f"{LABEL}.plist"
    return home / ".config" / "systemd" / "user" / UNIT


def log_path(home: Path) -> Path:
    return home / ".cache" / NAME / "service.log"


def render_plist(command: list[str], log: Path, path_env: str) -> bytes:
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": command,
        "WorkingDirectory": str(ROOT),
        "EnvironmentVariables": {"PATH": path_env, "PYTHONUNBUFFERED": "1"},
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": RESTART_S,
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
        "ProcessType": "Background",
    })


def _systemd_quote(arg: str, exec_word: bool = True) -> str:
    """A double-quoted word for ExecStart (exec_word) or Environment, with systemd's escapes.
    % starts a specifier in both; only ExecStart expands $, so only it doubles $."""
    escaped = arg.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
    if exec_word:
        escaped = escaped.replace("$", "$$")
    return f'"{escaped}"'


def _systemd_path(path: str) -> str:
    """A path setting such as WorkingDirectory: systemd takes it as is, without quotes."""
    return path.replace("%", "%%")


def render_unit(command: list[str], path_env: str) -> str:
    return "\n".join([
        "[Unit]",
        "Description=PSV Agent Remote bridge manager",
        "After=network-online.target",
        "Wants=network-online.target",
        "",
        "[Service]",
        f"ExecStart={' '.join(_systemd_quote(a) for a in command)}",
        f"WorkingDirectory={_systemd_path(str(ROOT))}",
        f"Environment={_systemd_quote('PATH=' + path_env, exec_word=False)}",
        "Environment=PYTHONUNBUFFERED=1",
        "Restart=on-failure",
        f"RestartSec={RESTART_S}",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ])


def install_commands(platform: str, path: Path, uid: int) -> list[list[str]]:
    if platform == "darwin":
        domain = f"gui/{uid}"
        return [["launchctl", "bootout", f"{domain}/{LABEL}"],  # an older copy; fails harmlessly if none
                ["launchctl", "bootstrap", domain, str(path)]]
    return [["systemctl", "--user", "daemon-reload"],
            ["systemctl", "--user", "enable", UNIT],
            ["systemctl", "--user", "restart", UNIT]]


def uninstall_commands(platform: str, uid: int) -> list[list[str]]:
    if platform == "darwin":
        return [["launchctl", "bootout", f"gui/{uid}/{LABEL}"]]
    return [["systemctl", "--user", "disable", "--now", UNIT]]


def status_command(platform: str, uid: int) -> list[str]:
    if platform == "darwin":
        return ["launchctl", "print", f"gui/{uid}/{LABEL}"]
    return ["systemctl", "--user", "status", "--no-pager", UNIT]


def _platform() -> str:
    if sys.platform == "darwin":
        return "darwin"
    if sys.platform.startswith("linux"):
        return "linux"
    raise SystemExit(f"Unsupported platform {sys.platform}: macOS (launchd) and Linux (systemd) only.")


def _run(argv: list[str], check: bool = True) -> int:
    code = subprocess.run(argv).returncode
    if check and code != 0:
        raise SystemExit(f"Failed ({code}): {' '.join(argv)}")
    return code


def install(platform: str, home: Path, uid: int, python: Path, watch_args: list[str], path_env: str,
            dry_run: bool = False, run=_run) -> Path:
    if not python.is_file():
        raise SystemExit(f"{python} not found. Create the venv first (see the README's setup).")
    command = manager_command(python, watch_args)
    path, log = service_path(platform, home), log_path(home)
    content = render_plist(command, log, path_env) if platform == "darwin" else render_unit(command, path_env).encode()
    commands = install_commands(platform, path, uid)
    if dry_run:
        print(f"# {path}\n{content.decode()}")
        for argv in commands:
            print("$ " + " ".join(argv))
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    log.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    for i, argv in enumerate(commands):
        run(argv, check=not (platform == "darwin" and i == 0))
    return path


def uninstall(platform: str, home: Path, uid: int, run=_run) -> None:
    path = service_path(platform, home)
    for argv in uninstall_commands(platform, uid):
        run(argv, check=False)  # not loaded is fine
    path.unlink(missing_ok=True)
    if platform == "linux":
        run(["systemctl", "--user", "daemon-reload"], check=False)


def main() -> None:
    argv = sys.argv[1:]
    watch_args = []
    if "--" in argv:
        watch_args, argv = argv[argv.index("--") + 1:], argv[:argv.index("--")]
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("install", "uninstall", "status"))
    parser.add_argument("--dry-run", action="store_true", help="install: print the service file and commands only")
    args = parser.parse_args(argv)
    platform, home, uid = _platform(), Path.home(), os.getuid()

    if args.action == "install":
        config = home / ".config" / NAME / "config.toml"
        if not config.exists() and not os.environ.get("PSV_REMOTE_HOST"):
            print(f"Note: {config} not found; the manager will use the default broker 127.0.0.1:1883.")
        path = install(platform, home, uid, ROOT / "hooks" / ".venv" / "bin" / "python", watch_args,
                       service_path_env(home), args.dry_run)
        if not args.dry_run:
            print(f"Installed {path}; the manager starts now and at every login.")
            if platform == "darwin":
                print(f"Log: {log_path(home)}")
            else:
                print(f"Log: journalctl --user -u {UNIT}. To keep it running while logged out: "
                      "sudo loginctl enable-linger $USER")
    elif args.action == "uninstall":
        uninstall(platform, home, uid)
        print("Uninstalled; the manager is stopped.")
    else:
        raise SystemExit(_run(status_command(platform, uid), check=False))


if __name__ == "__main__":
    main()
