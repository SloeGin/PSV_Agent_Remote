# PSV Agent Remote

Use a PlayStation Vita to read requests from your coding agent, approve commands,
answer questions, send a follow-up message, or stop a running turn. The computer
and Vita exchange messages through an MQTT broker on your network.

## Agent support

The computer's side is the **hub**, a small background program that comes with
[Shin Azabu](https://github.com/SloeGin/ShinAzabu) and with the VS Code extension
here. It goes on when both are closed.

| Agent | What it needs |
|---|---|
| **Claude Code — CLI and VS Code** | Hooks in Claude Code's settings. Shin Azabu's **Settings → Remote** shows them and writes them. |
| **Codex** | Nothing for sessions on Codex's shared App Server and those hired in Shin Azabu. A Codex that VS Code runs with a private App Server of its own is not reached. |

Kiro is no longer supported by the hub.

**An MQTT broker must be running**, on any computer that the Vita and the agents'
computer reach. Nothing here installs or starts it. Messages are described in
Shin Azabu's `docs/remote-protocol.md`, so other devices can be remotes as well.

The Python programs in `hooks/` did this work before (Claude hooks, Codex and
Kiro bridges, voice). They are kept for now, but the extension no longer uses
them. Do not run both: while the old hooks are installed, the hub does not
handle the remote.

## Features

- **Remote decisions.** Read command or file-change requests, approve or deny
  them, or answer the agent's questions. Available controls depend on the agent.
- **Replies and stop.** Continue an idle session with a D-pad quick reply or a
  typed message, queue a reply while it works, or request a stop. Delivery progress appears on
  the Vita.
- **Voice replies.** Hold ↑ then ✕ (or ✕ on **Speak**) and talk; a computer running the
  hub transcribes it with whisper.cpp, and the text arrives as a draft you
  check before sending.
- **Photo replies.** Hold ↓ then ✕ (or ✕ on **Photo**), take a picture of a
  sketch with the back camera, and send it with your typed or spoken words.
  Claude and Codex receive the image.
- **Readable conversations.** View your prompt and the agent's latest answer with
  Markdown, scrolling, and horizontal panning for wide tables and code blocks.
- **Multiple sessions.** Switch between sessions, hear a chime when one needs
  attention, and inspect its supported controls in the session list.
- **Sofa and desk modes.** Send decisions to the Vita in sofa mode, or handle them
  on the computer in desk mode. Charging switches modes automatically.
- **Desktop fallback.** Offline, expired and unsupported requests stay with the
  agent's normal computer-side dialog.
- **Battery-friendly dimming.** After the idle time set in Settings, the app
  stops drawing and lets the system dim the screen. It stays connected, still
  chimes when a session needs you, and any button or touch wakes it.
- **VS Code panel.** The extension's side-bar panel shows the hub, the broker,
  the remote and this computer's sessions, and keeps the hub running.
- **Pairing.** Scan the code that Shin Azabu shows, or type the Vita's six digits
  there. No address to type and no key to copy; everything between the Vita and
  the computer is sealed, whatever the broker is. Several computers can be paired.

## How it works

```text
Claude Code ── hooks ──────┐
                           ├── hub ── MQTT broker ── PS Vita
Codex ── App Server ───────┘    │
                    Shin Azabu, VS Code
```

## Requirements

- A **PS Vita with custom firmware** and VitaShell. Guides:
  [中文](docs/vita-hacking.zh.md) · [English](docs/vita-hacking.en.md).
- An **MQTT 3.1.1 broker**, such as Mosquitto, reachable by the computer and Vita.
- [Shin Azabu](https://github.com/SloeGin/ShinAzabu) on the computer running the agent, to set up the hub.
- **Python 3.11+** only for the old programs in `hooks/`.
- For **Claude replies**, Claude Code with `asyncRewake` hook support (tested with
  2.1.311). On older clients, omit the `psv_listen.py` hook entries.
- Optional, for **voice replies**: whisper.cpp and a ggml model on at least one
  computer running the hub (macOS or Linux).
- **VitaSDK** to build the Vita app. Building the VSIX from source also needs
  **Node.js 22+**, npm and a checkout of Shin Azabu. These build tools are not needed to
  install an already-built VSIX.

## Setup

### 1. Start the broker

What a paired Vita and the computer say is sealed, so a plain broker in your own
network will do. A Mosquitto listener can use:

```conf
listener 1883 0.0.0.0
allow_anonymous true
```

Add it to your Mosquitto configuration, start/restart the broker, and allow its
port through the host firewall. For a broker that is reached over the internet, use
TLS and a login; the Vita gets both when it is paired. TLS 1.2 is needed.

Without pairing, whoever reaches this listener can approve commands: see the
[TLS-PSK setup](#encrypted-broker-tls-psk) for the old hooks.

Example address throughout this guide: `192.168.1.20:1883`. Replace it with your
broker's actual address.

### 2. Connect your agents

In Shin Azabu, open **Settings → Remote**, fill in the broker, test it, and choose
**Let the office handle the remote…**. It shows what it changes in Claude Code's
settings first, takes out the old Python hooks if they are there, and can put them
back. Restart running Claude sessions once. Voice is on the same page.

If the old login service is installed, remove it afterwards with
`hooks/.venv/bin/python tools/service.py uninstall`.

The [VS Code extension](vscode-extension/README.md) is optional.

#### Without Shin Azabu: the old Claude hooks

```bash
cd hooks
python3 -m venv .venv
.venv/bin/python -m pip install "paho-mqtt>=2.0"
.venv/bin/python install.py
```

Create or edit `~/.config/psv-agent-remote/config.toml`:

```toml
broker_host = "192.168.1.20"
broker_port = 1883
```

Restart running Claude sessions once. Keep the checkout in place: the installed
hooks refer to it. Remove them with `.venv/bin/python install.py --uninstall`.

### 3. Install and connect the Vita app

Build `vita/build/psv_agent_remote.vpk` using the [Vita build guide](vita/README.md).
Upload it through VitaShell's FTP server, then open the VPK in VitaShell to install.

**Pair it.** In Shin Azabu open **Settings → Remote → Add a remote…**. On the Vita
press **START → Pair a computer** and point the back camera at the code. Both
screens show the same four digits; say yes in Shin Azabu.

If the code cannot be scanned, choose the six digits on the Vita (it has to be in
the same network as the computer, only this once) and type them in Shin Azabu.
Then the Vita asks whether the computer shows it as paired.

Do the same for each computer. All computers at the same broker are shown together.
For computers at another broker, choose one of them in Settings with ✕: the Vita
switches to its broker, and never by itself. A computer that has a paired remote no longer
listens to one that is not, such as version 1 of this app. Several remotes can be
paired with one computer; one is in use at a time, and Shin Azabu can hand over.

To forget a computer, press □ twice on it in Settings, and remove the Vita in Shin
Azabu as well. If a Vita is lost, remove it there: until then it can approve commands.

**With the old hooks** there is no pairing: press **START → Add broker** and enter
the broker's LAN address, such as `192.168.1.20`. Brokers are not used while a
computer is paired.

## Using it

| Input | Action |
|---|---|
| L / R | Previous / next session |
| SELECT | Session list: ✕ open, □ remove, △ view the highlighted session's capabilities |
| Left stick up/down, vertical drag | Scroll or move through a list |
| Left stick left/right | Choose an option |
| D-pad, then ✕ (session screen) | Quick actions; see below |
| D-pad (open reply drawer, decision, session list, settings, dialogs) | Move the highlight or choose an option |
| Right stick | Pan wide tables/code; switch the table being panned |
| Sideways drag on a table/code block | Pan horizontally |
| Front touch tap | Press a tab, option, list row or button |
| ✕ / ○ | Confirm / back; hold ✕ on **Speak** or **Keep speaking** to talk |
| □ | Hide/show a decision sheet, or open/fold the reply drawer |
| △ | Toggle sofa/desk on the main screen; show capabilities in the session list |
| START | Settings: computers, pairing, sound, touch, dimming, exit |

On the session screen, with no decision pending and the reply drawer folded, the
D-pad gives quick actions. Hold a direction until a
hint appears across the middle of the screen (0.2 s), then press ✕ while still
holding it:

| Hold | Session idle | Session working |
|---|---|---|
| ↑ | Hold ✕ to speak (or keep speaking into the draft) | Same |
| ← | Reply "Continue." | 待った! (stop) |
| → | Reply "Verify your work further before you finish." | — |
| ↓ | Open the camera | Same |

Only that order fires: pressing ✕ first, together with the direction, or before
the hint appears does nothing until ✕ is released and pressed again. A greyed
hint means the session can't do that action. A short press of a direction does
nothing.

A new request starts with no option selected and a half-second confirmation
lockout. The rear panel only scrolls the conversation and pans its code blocks and tables;
it never moves a highlight or presses anything. Any button closes
the capability popup without also activating the page underneath.

Typed replies remain drafts until **Send** is selected. A failed or unconfirmed
reply shows **NOT CONFIRMED** and preserves typed text.

To speak a reply, hold ↑ and then hold ✕ while talking (or highlight **Speak**
in the reply drawer and hold ✕), up to 30 seconds, and release. The transcript is added to the draft; nothing is
sent until you select **Send**. Hold ✕ on **Keep speaking** in the draft to add
more. Speak is dimmed when the session's computer cannot transcribe, and the
Vita's microphone is unmuted only while you hold ✕.

To send a photo, hold ↓ and press ✕ (or highlight **Photo** in the reply drawer
and press ✕). On the camera screen, R takes the picture; then ✕ uses it, R
takes another, and ○ cancels. The photo joins the draft with a thumbnail, and
you can add words with **Type…** or **Speak** before **Send**, or send the
photo alone. If a typed reply is already waiting for the agent's turn to end,
the photo joins that reply. **Remove photo** drops it and keeps the words. The
**Photo** row appears only for sessions that can take images.

Photos and speech are sealed like everything else once the Vita is paired. The hub saves each photo it
delivers in `~/.local/share/shinazabu-hub/photos/` and deletes saved photos after
24 hours. Claude receives the file's path and opens it with its Read tool.

Front touch can be disabled in Settings, where you also set how long the app
waits before dimming.

The application pages, home icon and LiveArea use the independent `#DDD23B`
palette. Conversations and capability popups use the corresponding Agent palette.

## Encrypted broker (TLS-PSK)

Only for the old hooks; a paired Vita needs none of this. On a network you share with others, use TLS with a pre-shared key between the Vita and the broker. An encrypted broker never falls back to plaintext. While one is selected, the Vita never switches to a plaintext broker on its own.

The hub can use TLS to the broker as well (Settings → Remote in Shin Azabu). The old Python bridges use plain MQTT; with those, run the bridge and broker on the same computer and connect the bridge to `127.0.0.1`; only the Vita uses the network-facing TLS listener.

1. **Generate a key** on any machine you own:

   ```bash
   python3 tools/psk_pair.py ~/psv-key
   ```

   This writes `psk.txt` (for the Vita) and `mosquitto.psk` (for the broker). Both files hold the same key and are readable only by you. Keep them out of chat and email.

2. **Pair the Vita.** Copy `psk.txt` to `ux0:data/psv_agent_remote/psk.txt`. VitaShell's FTP is unencrypted, so do this on a network you trust.

3. **Configure Mosquitto** on the broker host:

   ```bash
   sudo install -o mosquitto -g mosquitto -m 600 mosquitto.psk /etc/mosquitto/psv.psk
   sudo cp tools/mosquitto-psk.conf /etc/mosquitto/conf.d/psv-agent-remote.conf
   sudo systemctl restart mosquitto
   ```

   [tools/mosquitto-psk.conf](tools/mosquitto-psk.conf) keeps port 1883 on localhost for the Python bridge and opens port 8883 with TLS-PSK on the network. Remove any other `listener` lines, such as the plaintext example above.

4. **Point the computer bridge at localhost**: set `broker_host = "127.0.0.1"` in `config.toml`.

5. **Check the broker** (needs `mosquitto-clients`):

   ```bash
   python3 tools/check_broker.py --lan-ip <broker LAN IP> --psk-file <(sudo cat /etc/mosquitto/psv.psk)
   ```

   All three checks should pass: port 1883 is closed on the network, port 8883 accepts the key, and port 8883 refuses a wrong key.

6. **Add the broker on the Vita** as `tls://<broker LAN IP>` (port 8883 by default). It shows a `TLS` tag. If it cannot connect, the row says why: `No key: pair this PSV first`, `Key rejected`, `TLS error`, or `Can't reach broker`.

## Testing without a Vita

`tools/fake_psv.py` answers requests that are not sealed (the old hooks, or a hub that nothing is paired with):

```bash
hooks/.venv/bin/python tools/fake_psv.py --host 192.168.1.20
```

Use `--mode desk` to simulate desk mode. `--auto allow` approves requests without
prompting; use it only with a dedicated test session and test broker.

## Development

```bash
hooks/.venv/bin/python -m pip install pytest
hooks/.venv/bin/python -m pytest -q hooks/tests
make -C vita/tests
cd vscode-extension && npm ci && npm run prepare-hub -- <ShinAzabu checkout> && npm test
```

| Path | Contents |
|---|---|
| `hooks/` | The old Python programs: Claude hooks and installer, Codex and Kiro bridges, voice, and their tests |
| `vscode-extension/` | The VS Code panel, which brings the hub along |
| `vita/` | Vita C app, host tests, fonts, icons and LiveArea artwork |
| `tools/` | Broker, pairing, test-client and asset-generation tools |
| `docs/` | Setup guides, Codex and Kiro technical notes and HTML mockups |

Local probes, runtime captures, build outputs, generated keys and user
configuration do not belong in Git. The repository's ignore rules cover common
cases; inspect `git status` before publishing. VSIX packaging copies the
hub of one Shin Azabu commit, named in `runtime/hub/FROM`.

## License

MIT, see [LICENSE](LICENSE), except for the parts below.

Fonts are subsets of Noto Sans SC, JetBrains Mono and Space Grotesk, under the
SIL Open Font License (`vita/assets/OFL-*.txt`). Vendored cJSON and Eclipse Paho
MQTTPacket retain their licenses in `vita/third_party/`, as does quirc (ISC), which reads
the codes and has two marked changes of ours. The VSIX includes dependency
license metadata inside its bundled wheels.
