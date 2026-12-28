# PSV Agent Remote

Use a PlayStation Vita to read requests from your coding agent, approve commands,
answer questions, send a follow-up message, or stop a running turn. The computer
and Vita exchange messages through an MQTT broker on your network.

## Agent support

The computer's side is the **hub** (`hub/`), a small background program. Set it up
from a terminal with `agent-remote`. The VS Code extension here and other apps can bring it
along; all use the same one, and it goes on when they are closed.

| Agent | What it needs |
|---|---|
| **Claude Code — CLI and VS Code** | Hooks in Claude Code's settings. `agent-remote setup` shows them and writes them. |
| **Codex** | Nothing for sessions on Codex's shared App Server. A Codex that VS Code runs with a private App Server of its own is not reached. |

**An MQTT broker must be running**, on any computer that the Vita and the agents'
computer reach. Nothing here installs or starts it. Messages are described in
[docs/remote-protocol.md](docs/remote-protocol.md), so other devices can be remotes as well.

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
- **Pairing.** Type the six digits that the Vita shows into the terminal. No address to type and no key to copy; everything between the Vita and
  the computer is sealed, whatever the broker is. Several computers can be paired.

## How it works

```text
Claude Code ── hooks ──────┐
                           ├── hub ── MQTT broker ── PS Vita
Codex ── App Server ───────┘    │
     agent-remote, VS Code, other apps
```

## Requirements

- A **PS Vita with custom firmware** and VitaShell. Guides:
  [中文](docs/vita-hacking.zh.md) · [English](docs/vita-hacking.en.md).
- An **MQTT 3.1.1 broker**, such as Mosquitto, reachable by the computer and Vita.
- On the computer running the agent (macOS or Linux): **Node.js 22+** for
  `agent-remote`.
- For **Claude replies**, Claude Code with `asyncRewake` hook support (tested with
  2.1.311).
- Optional, for **voice replies**: whisper.cpp and a ggml model on at least one
  computer running the hub (macOS or Linux).
- **VitaSDK** to build the Vita app. Building the VSIX from source also needs
  **Node.js 22+** and npm. These build tools are not needed to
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

Example address throughout this guide: `192.168.1.20:1883`. Replace it with your
broker's actual address.

### 2. Connect your agents

In a checkout of this repository, on the computer that runs the agents:

```bash
npm --prefix hub ci --omit=dev
node hub/bin/agent-remote.mjs setup
```

It asks for the broker and tests it, shows the lines for Claude Code's settings before it
writes them (a copy of the file is kept), offers to start
the hub at login, and pairs the Vita: install the app first ([step 3](#3-install-and-connect-the-vita-app)),
or pair later with `agent-remote pair`. Restart running Claude sessions once.

| `node hub/bin/agent-remote.mjs …` | |
|---|---|
| `status` | What runs, and what is wrong when it does not |
| `pair`, `remotes`, `rename`, `remove`, `use` | One more remote; the list; its name; take it away; hand over to it |
| `voice on` | Writes down what you say to the Vita. Needs `whisper-cli` (whisper.cpp); fetches a model of 550 MB after asking |
| `start`, `stop` | The hub. After `git pull`, `start` runs the new one |
| `off` | Lets go of the remote, and takes the hooks out unless another app uses the hub |

On a Mac, allow the hub under **System Settings → Privacy & Security → Local Network** when the
broker is on another computer: the permission is that of the app which started it, such as your terminal.
Without it `status` says that the broker cannot be reached.

On a Linux server that you use over ssh, systemd ends the hub when you log out, unless you
allow it to stay: `loginctl enable-linger`.

What you do not answer on the Vita is asked in Claude's or Codex's own dialog, or by an app
that answers through the hub.

The [VS Code extension](vscode-extension/README.md) is optional.

### 3. Install and connect the Vita app

Build `vita/build/psv_agent_remote.vpk` using the [Vita build guide](vita/README.md).
Upload it through VitaShell's FTP server, then open the VPK in VitaShell to install.

**Pair it from the terminal.** Run `node hub/bin/agent-remote.mjs pair` (`setup` does it as
well). On the Vita press **START → Pair a computer**, then □ for six digits, and type them
into the terminal. The Vita has to be in the same network as the computer, only this once.
Then the Vita asks whether the computer shows it as paired.

An app that uses the hub may show a code instead: point the Vita's back camera at it. Both
screens show the same four digits; say yes in the app. This also works for a computer in
another network.

Do the same for each computer. All computers at the same broker are shown together.
For computers at another broker, choose one of them in Settings with ✕: the Vita
switches to its broker, and never by itself. A computer that has a paired remote no longer
listens to one that is not. Several remotes can be
paired with one computer; one is in use at a time, and `agent-remote use` hands over.

To forget a computer, press □ twice on it in Settings, and remove the Vita on the computer
(`agent-remote remove`) as well. If a Vita is lost, remove it there: until then it can approve commands.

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
delivers in `~/.local/share/agent-remote/photos/` and deletes saved photos after
24 hours. Claude receives the file's path and opens it with its Read tool.

Front touch can be disabled in Settings, where you also set how long the app
waits before dimming.

The application pages, home icon and LiveArea use the independent `#DDD23B`
palette. Conversations and capability popups use the corresponding Agent palette.

## Development

```bash
make -C vita/tests
npm --prefix hub ci && npm --prefix hub test && npm --prefix hub run typecheck
cd vscode-extension && npm ci && npm run prepare-hub && npm test
```

| Path | Contents |
|---|---|
| `hub/` | The hub, its remote layer, `agent-remote` and their tests |
| `vscode-extension/` | The VS Code panel, which brings the hub along |
| `vita/` | Vita C app, host tests, fonts, icons and LiveArea artwork |
| `tools/` | Tools that make the fonts, icons and artwork |
| `docs/` | The remote's protocol, setup guides and HTML mockups |

Local probes, runtime captures, build outputs, generated keys and user
configuration do not belong in Git. The repository's ignore rules cover common
cases; inspect `git status` before publishing. VSIX packaging copies the
hub of one commit, named in `runtime/hub/FROM`. Other apps can keep such a copy as well: give the hub
a new version in `hub/package.json` before either is released with another one.

## License

MIT, see [LICENSE](LICENSE), except for the parts below.

Fonts are subsets of Noto Sans SC, JetBrains Mono and Space Grotesk, under the
SIL Open Font License (`vita/assets/OFL-*.txt`). Vendored cJSON and Eclipse Paho
MQTTPacket retain their licenses in `vita/third_party/`, as does quirc (ISC), which reads
the codes and has two marked changes of ours. The VSIX includes dependency
license metadata inside its bundled wheels.
