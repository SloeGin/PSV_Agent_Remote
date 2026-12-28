// @ts-check
// What the command line says. "agent-remote" before a command is replaced by the way it was called.

export const USAGE = `Usage: agent-remote <command>

  setup                   the broker, the hooks of Claude Code, and a first remote
  pair                    pairs one more remote, by the six digits it shows
  status                  what runs, and what is wrong when it does not
  remotes                 the paired remotes
  rename <remote> <name>  gives one another name
  remove <remote>         takes one away: it can no longer see or answer anything
  use <remote>            hands over to another one that is there
  voice on | off          whether this computer writes down what is said to a remote (whisper.cpp)
  start | stop            the background program (the hub), for everybody who uses it
  off                     lets go of the remote and takes the hooks out

<remote> is its name, or the beginning of its id.`;

/** Why a broker cannot be used, or something was not done. @type {Record<string, string>} */
export const WHY = {
  address: "The broker cannot be reached: check the address and the port, and that it runs. On a Mac, the app that started the hub also needs System Settings > Privacy & Security > Local Network; to start it from this terminal instead: agent-remote stop, then agent-remote start.",
  login: "The broker does not accept the user name or password.",
  certificate: "The broker's certificate is not trusted: name the file of its own authority, and use the address that the certificate is for.",
  "not-allowed": "Connected, but this login may not read and write the topics claude/# and remote/#. Allow them in the broker.",
  "no-answer": "No answer: perhaps another port, or this port wants (or does not want) TLS.",
  broken: "The connection was cut. Try again.", closed: "The connection was closed. Try again.",
  "no-broker": "There is no broker yet: run agent-remote setup.", "no-hub": "The background program does not answer. Run agent-remote start.",
  "bad-host": "That is no address.", "bad-port": "The port is a number from 1 to 65535.", "bad-user": "A password needs a user name.",
  "bad-ca": "That file is no certificate in PEM format.", "bad-identity": "The name of the pre-shared key must not be empty or contain spaces or colons.",
  "bad-key": "The pre-shared key is 32 to 128 hex digits.",
  settings: "Claude Code's settings were not changed.", "not-saved": "It could not be saved: check the free space and the permissions.",
};

/** Why nothing was paired. @type {Record<string, string>} */
export const OVER = {
  time: "The two minutes are over.", digits: "Three times the wrong digits.", no: "", left: "The remote is gone.", broker: "The connection to the broker was cut.",
  closed: "Cancelled.", "not-saved": WHY["not-saved"], off: "The remote is not set up on this computer: run agent-remote setup.", "no-hub": WHY["no-hub"],
};

/** @type {Record<string, string>} */
export const VOICE = { "no-program": "whisper-cli is not installed (macOS: brew install whisper-cpp)", "no-model": "there is no speech model. Run agent-remote voice on", "no-broker": "waits for the broker", measuring: "measuring how fast this computer is", failed: "whisper-cli failed" };
