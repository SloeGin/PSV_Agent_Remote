# PSV Agent Remote for VS Code

Automatically connect Codex sessions to your PlayStation Vita. Install this
extension once, then open VS Code: the bridge manager discovers existing and new
sessions without per-thread setup. The extension also starts Kiro sessions from
its panel, and transcribes voice replies spoken on the Vita.

## Install

Requires desktop VS Code on **macOS or Linux**, **Python 3.11+**, a reachable MQTT
broker, and a Vita running the Agent Remote client. The extension includes the
Python bridge, paho-mqtt 2.1.0 and websockets 15.0.1. Running the installed extension
does not require a repo checkout, a virtual environment, pip installation, or an
additional API key.

1. **Build the VSIX once** from this directory (Node.js 20+, npm and Python with
   pip are needed on the build machine):

   ```bash
   npm ci
   npm run package
   ```

2. In VS Code, run **Extensions: Install from VSIX…**, select
   `dist/psv-agent-remote-0.1.1.vsix`, and enable it in a trusted window. For a
   Remote SSH window, also install it on that host (**Install in SSH: host**).
3. Run **PSV Agent Remote: Configure** and set **Broker Host** and **Broker Port**,
   or reuse the existing configuration file below. Open Codex and use it normally.

The extension starts the background Codex bridge service automatically. There is
no per-session setup and no need to launch `psv_codex.py watch` separately. After
a reboot, reopening VS Code starts the service again. The MQTT broker itself must
already be running; the extension does not start it.

If Python is not found, open **PSV Agent Remote: Configure** and set **Python Path**
to its executable. The extension searches `python3` and standard local paths.

## Connect and configure

The extension uses the existing `~/.config/psv-agent-remote/config.toml` broker
configuration. Alternatively set **Broker Host** and **Broker Port** in VS Code's
PSV Agent Remote settings. The broker configuration is shared with Claude hooks;
the extension does not install or change those hooks.

The **PSV Agent Remote** panel in the Activity Bar shows:

- **Connection**: whether the broker is reachable, and whether the Vita is online
  and in sofa or desk mode.
- **Sessions**: every session on the broker (Claude Code, Codex and Kiro, from all
  your computers) and its state. Codex sessions you removed on the Vita are listed
  as "removed on Vita", with **Show on Vita** to bring one back.
- **Kiro in this window**: **Start** or **Stop** a Kiro session for each workspace
  folder (see [Kiro support](https://github.com/SloeGin/PSV_Agent_Remote/blob/main/docs/kiro-integration.md)).

Its title bar has Reconnect, Configure and Show logs. The status bar shows the
manager state and the number of managed sessions. Click it for:

- **Connect** and **Disconnect this window**.
- **Reconnect**, including applying changed settings to an extension-owned manager.
- **Configure** and **Show logs**.

**Auto Start** is on by default. Turning it off persists across VS Code restarts;
Connect still works manually. Disconnect pauses only this window until Connect
or the next VS Code launch.

Multiple VS Code windows share one manager. Closing one releases only its own
connection. After the last window closes, the extension-owned manager stops
after a short grace period and cleans up its bridge processes. A crashed window's
connection expires automatically. No OS login service is installed.

An independently launched, compatible persistent manager can be reused. Closing
VS Code does not stop that manager.

If a manager with different settings is already running (for example after you
change the broker or update the extension):

- An extension-owned manager that no window is using is replaced automatically.
- One that another window is using is left alone, and the status names the
  settings that differ. Make the settings match, or run **Reconnect** to take it
  over.
- A manually started manager is never replaced. Stop it, then run **Reconnect**.

## Voice replies

On the Vita, hold ✕ on **Speak** in a session's reply drawer and talk; the
transcript arrives in the draft for you to check, edit and send. The extension
transcribes it on your own machines with [whisper.cpp](https://github.com/ggml-org/whisper.cpp);
the audio goes from the Vita to the broker to the transcriber and nowhere else.

1. Install whisper.cpp on the machine that runs the workspace (the remote host
   in a Remote SSH window): `brew install whisper-cpp` on macOS; on Linux, your
   distribution's package or a build from source. The extension looks for
   `whisper-cli` on PATH and in the Homebrew locations, or set
   **PSV Agent Remote › Voice: Whisper Path**.
2. Run **PSV Agent Remote: Download Voice Model** (about 550 MB,
   `ggml-large-v3-turbo-q5_0`, good with Chinese and English mixed in one
   sentence), or point **Voice: Model** at a ggml model you already have.
3. The panel's **Voice** row says whether this computer transcribes.

When several computers on the same broker can transcribe, they pick one
automatically: the most capable model wins, then the fastest machine. If it
goes away, another takes over. **Voice: Language** (default `auto`) and
**Voice: Prompt** tune whisper; turn **Voice: Enabled** off to keep a machine
out of it.

## Codex runtimes

**Frontend IPC** is enabled by default for local Codex frontend sessions,
including VS Code. It is the internal, version-dependent interface verified with
Codex `0.164.0-alpha.11.1` / extension `26.1021.22027`. Stream version mismatches
disable the affected bridge. The extension does not modify the official Codex
extension or use its private stdio connection.

For CLI sessions, add each existing shared Unix App Server socket to **App Server
Sockets** once. An ordinary CLI with private stdio is not attachable this way.
Empty defaults retain the manager's standard socket discovery. Optional settings
override the frontend socket, read-only state index and stable host ID. The local
index defaults to `~/.codex/state_5.sqlite`; only live-owned interactive sessions
are bridged, not archived history or spawned agents.

The extension runs wherever the workspace runs, next to Codex. In a Remote SSH
window that is the remote host: install the extension there too (**Install in
SSH: host**), and set **Broker Host** in that host's Remote settings (or its own
`~/.config/psv-agent-remote/config.toml`). The host needs Python 3.11+ and must
reach the broker. Windows is not supported.

## Development

From this directory:

```bash
npm ci
npm test
npm run package
```

Packaging requires Python with pip and downloads the two pinned pure Python
wheels. Generated runtime files, dependencies and `dist/` artifacts are ignored
by Git. Only production Python sources are copied; local probes and user
configuration are excluded. This local VSIX is not published to the Marketplace.

Dependency license metadata is included inside each bundled wheel.

## Read-only Codex sessions

With frontend discovery enabled, the manager also looks for active local Codex
writer locks. Sessions without a control connection appear as **read only**.
The bridge uses task events in the local session log to estimate activity and
shares the working directory and status with the broker. Conversation text
stays local for these sessions. Use the computer for replies and approvals.
