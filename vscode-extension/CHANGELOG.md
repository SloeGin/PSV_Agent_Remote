# Changelog

## 0.1.1

- Discover local read-only Codex sessions and retry the default App Server socket.
- Clear stale Vita status when the broker subscription drops.
- Restart a disconnected extension manager on Reconnect or after an independent
  MQTT connection succeeds. Leave manually started services alone.

## 0.1.0

- Automatically discover local Codex sessions and bridge them to the Vita.
- Share one manager across VS Code windows and clean up after the last window closes.
- Provide connection controls, status, settings and logs.
- Bundle the Python bridge and its pure Python dependencies.
