# PSV Agent Remote for VS Code

Shows your remote control and the coding agents it reaches, in a panel in the
Activity Bar, and keeps their background program running: the **hub**. The hub is
the same one that [Shin Azabu](https://github.com/SloeGin/ShinAzabu) uses. It
carries approvals, questions, messages, photos and voice between Claude Code,
Codex and the remote, and goes on when VS Code is closed.

## Install

Desktop VS Code on **macOS or Linux**. No Python, and nothing else to install.

Build the VSIX once (Node.js 22+, npm and a checkout of Shin Azabu):

```bash
npm ci
npm run prepare-hub -- /path/to/ShinAzabu
npm run package
```

In VS Code run **Extensions: Install from VSIX…** and choose
`dist/psv-agent-remote-0.2.0.vsix`. For a Remote SSH window, also install it on
that host.

## Set up

The broker, the remote and voice are set in Shin Azabu: **Settings → Remote**.
The extension has no settings for them, and never writes Claude Code's settings.

When you update from 0.1: the settings for the broker, Python, Codex and voice are
gone. A broker in `~/.config/psv-agent-remote/config.toml` is offered in Shin
Azabu; a broker that was only set in VS Code has to be entered there once.

## Panel

- **Hub, Broker, Remote, Voice:** what runs, and what is wrong when it does not.
- **Sessions:** the Claude Code and Codex sessions on this computer that the
  remote can see. What they ask is not shown here: answer it on the remote, in
  Shin Azabu or in the agent's own dialog.

**Connect** starts the hub also when you stopped it by hand. **Auto Start** (on by
default) starts it with VS Code, but leaves a hub you stopped alone.

## Tests

```bash
npm test                        # needs prepare-hub first, or the hub's tests are skipped
test/integration/run.sh         # in a VS Code with a profile and a hub folder of its own
```
