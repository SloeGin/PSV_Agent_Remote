# What a remote control says and hears

A remote control shows the agents of one or more computers, answers what they ask, and sends them messages. It talks to the
hub of each computer (`hub/`) through an MQTT 3.1.1 broker. This page is enough to write one.

There are two ways to talk. A **paired** remote has a key of its own with every computer, and everything between them is sealed: this is
how a new remote should work, see [Pairing](#pairing) and [The sealed line](#the-sealed-line); `remote-vectors.json` beside this page has
examples of every message, with the keys, to check yours against. The **open** way, without keys, is what
PSV Agent Remote 1 speaks. The messages (sessions, requests, answers, voice) are the same in both.

All messages are JSON in UTF-8 unless noted, at most 131 072 bytes. Everything is sent with QoS 1. "Kept" is MQTT's *retained*;
an empty kept message takes one away. Fields a remote does not know are to be ignored.

`<sid>` names a session: up to 63 bytes without `/`, `+` or `#`. `<rid>` names one request: up to 23 bytes.

## The open way

Only while nothing is paired with the computer, and only if the person has agreed to it. After the first pairing the computer never
listens to it again by itself.

| Topic | Body | |
|---|---|---|
| `claude/psv/online` | `1` or `0`, kept | `1` after every connection. `0` before leaving, and as the last will (kept) |
| `claude/psv/mode` | `sofa` or `desk`, kept | In `sofa` the remote is asked; in `desk` the computer is. Send it after every connection and every change |

Only one remote can use a broker this way. It subscribes to `claude/session/#` and `claude/transcriber/+`.

## Sessions, from the computer

| Topic | Body |
|---|---|
| `claude/session/<sid>/status` | kept: `{ state, project, cwd, client, summary, ts, agent, capabilities }`. Empty: the session is over |
| `claude/session/<sid>/turn` | kept: `{ items: [{ k, t }], ts }`, the last exchange. `k` is `you` or `assistant` (older: `claude`) |

- `state`: `idle`, `running`, or `waiting` (it asks something). `ts`: seconds since 1970.
- `agent`: `claude` or `codex`; without it: `claude`.
- `capabilities`: `{ approval, questions, reply, stop, photo, voice }`, each true or false: what may be sent to this session. `voice` is
  there only on a sealed line: whether this computer can write down what is said.
- A computer also sends itself `claude/session/hub-<random>/check`, not kept, to see that the broker passes its messages on. Ignore it, as any
  topic under a session that is not described here.
- To take an idle session off the list, publish an empty kept `status`. It comes back when the agent works again.

## Requests

The computer publishes, kept, on `claude/session/<sid>/request/<rid>`:

```
{ rid, kind: "approval", tool, title, body, options: [{ id, label }], cwd, timeout_s, ts }
{ rid, kind: "question", tool, title, questions: [{ header, question, multi, allow_other, options: [{ label, description }] }], cwd, timeout_s, ts }
```

- `body` is all that will be done. Show all of it before "allow" can be pressed.
- Up to 5 `options`, 4 `questions` with 4 options each. Room to have in bytes: `header` 31, `question` 511, option `label` 63,
  `description` 159. Longer texts come already cut, with "…".
- An empty message on the same topic: the request is over. It was answered elsewhere, moved to the computer, or ran out.
- `timeout_s` counts from the moment it was sent. No answer counts after it.
- One that is still asked after a break in the connection comes again with a new `rid`. An answer to an old one does nothing.

The remote answers on `claude/session/<sid>/response/<rid>`, not kept, with the same `rid` inside:

```
{ rid, choice }                    approval: the id of one of its options
{ rid, choice: "deny_note", note } with the person's words, up to 1000 characters
{ rid, answers: [{ selected: [0, 2], other: "own words" }] }   one for every question; without multi exactly one of all
{ rid, choice: "mac" }             it shall be asked at the computer
```

An answer has counted once the request is over. Until then show it as sent, not as done.

## Messages to an agent

The remote publishes, kept, on `claude/session/<sid>/reply`; the computer takes it away once it is dealt with:

```
{ id, kind: "text", text, photo: { mime: "image/jpeg", data: <base64> } }   photo may be left out; at most 131 072 bytes before base64
{ id, kind: "stop" }      stop working
{ id, kind: "cancel" }    take back the waiting message with this id
```

`id`: up to 23 bytes, new for every message (for `cancel`, the one of the message). How it goes comes, kept, on
`claude/session/<sid>/reply_state` as `{ id, state }`:

| State | |
|---|---|
| `received` | the computer has it |
| `queued` | it waits until the agent has finished. A newer message takes its place |
| `delivered` | the agent has it |
| `cancelled` | taken back, or replaced |
| `stopping`, `stopped` | the agent is told to stop; it has stopped |
| `ignored` | nothing to stop |
| `failed` | it did not get there. It is not sent again |

## Voice

Sound is 16 000 Hz, one channel, signed 16 bit, little endian, at most 30 s.

1. Open way: look at `claude/transcriber/+`: while one is there, some computer can write down what is said. Sealed line: the session's
   `capabilities.voice` says it, and only the session's own computer gets the sound.
2. Publish pieces of it on `claude/voice/<vid>/<n>`, `n` from 0, raw, not kept. `<vid>` is new for every recording, up to 23 bytes.
3. At the end publish `claude/voice/<vid>/end`: `{ sid, chunks, ms }`, or `{ sid, cancel: true }`.
4. The text comes, kept, on `claude/session/<sid>/voice`: `{ id: <vid>, text }` or `{ id: <vid>, error }`. Give up after 30 s.

Let the person read the text before it is sent as a message.

In the open way computers choose among themselves who writes it down: each announces `{ v: 1, host, model, rank, score_ms }`, kept, on
`claude/transcriber/<host>`, with an empty kept last will. The highest `rank` wins, then the lowest `score_ms`, then the first `host`.

## The sealed line

`P` is the pairing's id, `K` its key of 32 bytes, `R` the remote's own id and `H` the computer's, all from [pairing](#pairing); the ids
are 16 hex digits. Nothing here is kept on the broker, everything is QoS 1.

| Topic | |
|---|---|
| `remote/<P>/r` | from the remote |
| `remote/<P>/h` | from the computer |
| `remote/<R>/gone`, `remote/<H>/gone` | empty; the last will of each side, and sent before leaving. It is not sealed, and an old connection's last will can come late: say hello (the computer: `01`), and believe it only when nothing comes back within 3 s |
| `remote/<H>/check` | the computer to itself. Ignore it |

The remote subscribes to `remote/<P>/h` and `remote/<H>/gone` for each of its computers. The first byte says what a message is:

| Byte | From | Then follows |
|---|---|---|
| `01` | computer | nothing. "Say hello" |
| `02` | remote | `r` (16 random bytes), `HMAC(K, "hello" P r)` |
| `03` | computer | `h` (16 random bytes), `time` (8), `HMAC(K, "welcome" P r h time)` |
| `04` | both | `count` (8), `nonce` (12 random bytes), the sealed text, its tag (16) |

- HMAC is HMAC-SHA-256; its parts stand one after the other, `P` as its 16 letters. Numbers are big endian. `time` is in seconds since 1970.
- Every connection begins with `02`, and so does every `01`. After `03` both have two new keys of 32 bytes:
  `HKDF-SHA-256(key K, salt r h, info "remote v1 r")` for what the remote sends, and `"remote v1 h"` for what the computer sends.
- The text is `length of the topic` (2), the topic, the body; sealed with AES-256-GCM. Authenticated with it: the MQTT topic, then the
  first 9 bytes of the message (`04` and `count`).
- `count` begins with 1 under new keys and grows with every message. Refuse one that is not greater than the last.
- A message that does not open is dropped without an answer. The computer keeps its old keys until something arrives under the new ones.
- The remote takes the computer's `time` for its own clock: its own may be wrong.
- Say hello at most once a second when asked for it (`01`, `gone`), and every 30 s while the line is not up.

A message to an agent (`session/<sid>/reply`) can be lost with a connection: send it again after every welcome until a `reply_state` with its
`id` has come. The computer takes each `id` once.

**Topics inside** are those of this page without `claude/`: `session/<sid>/status`, `session/<sid>/request/<rid>`, `voice/<vid>/<n>` and
so on. "Kept" does not exist here: after every welcome forget what you knew of this computer. The remote sends its `mode` (`sofa` or
`desk`), then the computer tells everything. Besides these:

| Topic inside | From | Body |
|---|---|---|
| `mode` | remote | `sofa` or `desk`, after every welcome and every change |
| `busy` | computer | `{ by }`: another remote, of this name, is in use, and nothing more is told or asked here. `{ by: null }`: the place is yours now |
| `removed` | computer | this pairing is over: forget the key |
| `broker` | computer | `{ b, ca }`: the computer moves to another broker, `b` and `ca` as in the offer below. Once it is taken over, answer `broker` with an empty body, then connect there |

One remote at a time holds the place at a computer, the first that says hello. It is free when that one leaves, or the person gives it to
another one on the computer. An answer counts only from the one that holds it.

## Pairing

The person opens a window on the computer; it stays open for 120 s, and pairs one remote. Both ways are an ECDH on the curve P-256 with new
keys on both sides. A public key is written as 65 bytes (`04`, x, y), and all bytes inside JSON as base64url without `=`.

In this part too numbers are big endian, HMAC is HMAC-SHA-256, and its parts and those of a message stand one after the other.

From the shared secret `Z` (x, 32 bytes) and a `salt` come, with `all = salt, the computer's public key, the remote's public key`:

```
HKDF-SHA-256(key Z, salt all, info "remote pair <what>")
  line      32 bytes: the key K of the sealed line
  offer     32 bytes: seals the offer
  stored    32 bytes: marks the last message
  check      4 bytes as a number, modulo 10 000, as 4 digits
  digits     4 bytes as a number, modulo 1 000 000, as 6 digits
```

### By a code

The QR code holds `AR1.` and base64url of:

```
{ v: 1, id, s, k, b, f, n, at }
```

- `id`: names this pairing. `s`: a secret of 16 bytes. `k`: SHA-256 of the computer's public key. `n`: its name. `at`: its clock in seconds.
- `b`: how to reach the broker: `h` addresses to try in order, `p` the port, `t` 0 plain, 1 TLS, 2 TLS with a pre-shared key; perhaps `u`
  and `w` (user and password), `i` and `y` (identity and key, t = 2), `sn` (the name in the certificate, if it is none of `h`).
- `f`, with t = 1: SHA-256 of the public key (SubjectPublicKeyInfo) in the broker's own certificate. Until the offer has brought the
  authority's certificate, accept a certificate with this key and no other. Never go on without TLS.
- A code with another number after `AR` is for a newer remote. **It holds the broker's login: do not store or show it.**

Then, through the broker:

| | Topic | Message: 32 bytes of HMAC, then the text itself |
|---|---|---|
| 1 | `remote/<id>/p/r` | `HMAC(s, "remote" text) text`, text = `{ k, far, n, d }`: public key, the remote's id `R`, its name, its kind (`vita`) |
| 2 | `remote/<id>/p/h` | `HMAC(s, "hub" text) text`, text = `{ k }`. Its SHA-256 must be the code's `k` |

`salt` is `s`. Both screens show `check`, and the person says yes on the computer.

### By six digits

For a remote without a camera, in the same local network.

1. Send the four bytes `AR?1` by UDP to port 47800, to the broadcast address. A computer with an open window answers `{ v: 1, n, p }`: its
   name and a TCP port. Offices only answer to private addresses.
2. Connect to that port. Every message there has its length in front (4 bytes): at most 8192 from the remote, 16 384 from the computer. An
   computer answers eight times while its window is open, then no more: nobody shall draw digits until they fit.

| | From | Message |
|---|---|---|
| 1 | remote | SHA-256 of message 3, so that nobody in between can choose a key that makes the digits match |
| 2 | computer | `{ k, r }`: public key, 16 random bytes |
| 3 | remote | `{ k, far, n, d, r }`, as above, with 16 random bytes of its own |

`salt` is the computer's `r`, then the remote's. The remote shows `digits`; the person types them on the computer, which ends the pairing
at the third wrong ones. The remote learns nothing about the broker before that.

### The offer, in both ways

After the yes the computer sends `nonce` (12), the text sealed with AES-256-GCM under `offer`, and its tag (16), with no additional data:

```
{ pid, hub, n, at, b, ca }     P, H, the computer's name, its clock, the broker as in the code, and its authority's certificate (PEM, t = 1)
```

The remote stores the pairing and answers `HMAC(stored, "stored")`. Only then the computer stores it, and answers `HMAC(stored, "done")`.
Without that answer say that the person should look whether the computer lists the remote. **Store nothing before the offer.**
In the way by digits the offer alone does not prove that it was the right computer that said yes: ask the person whether the computer shows the
remote as paired, and store it after that.

From then on trust a TLS broker by `ca` and its address (or `sn`), and connect to `b` as in [The sealed line](#the-sealed-line).

## Safety

**Paired:** whoever has the broker, its login or the network can neither read nor say anything. They can see the ids, when something is
sent and how much, and they can keep messages from arriving; what was sent earlier does not count again. While a remote is paired by a code,
the broker also sees its name and the public keys. A remote that is lost can be
removed on the computer; whoever holds it until then can approve commands, so lock it away like a key.
Any program that runs under the person's own account on the computer can read the keys there, and the hub's door is open to it.

**Open:** none of it is secret or signed. Whoever can write to the broker can approve commands. Use it only with a broker on the same
computer, or one with TLS and a login that nobody else has.
