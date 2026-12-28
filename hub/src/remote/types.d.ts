// What the remote layer is told and gives back, as plain data. It knows no agent and nothing of the hub.

/** Where the broker is. ca: the text of the authority's certificate; without it those this computer trusts. */
export interface Broker {
  host: string;
  port: number;
  tls: false | { ca?: string } | { psk: { identity: string; key: string } };
  user?: string;
  password?: string;
}

/** Why a connection ended. broken: it was there; closed: by ourselves. */
export type Why = "address" | "login" | "certificate" | "not-allowed" | "no-answer" | "broken" | "closed";

export type Choice = "allow" | "allow_session" | "deny" | "deny_note" | "deny_stop";

/** What the remote is asked. The texts are safe to show as they are. */
export interface RemoteAsk {
  id: string;
  kind: "approval" | "question";
  /** The name of the tool that asks. */
  tool: string;
  origin: { session: string; cwd: string };
  runs: { label: string; text: string }[];
  says: string;
  more: { name: string; value: string }[];
  rules: { kind: string; text: string }[];
  /** Something is missing in the texts. */
  cut: boolean;
  choices: Choice[];
  questions: { header: string; question: string; multi: boolean; freeText: boolean; options: { label: string; description: string }[] }[];
  /** The last moment an answer counts (ms). */
  until: number;
}
export type RemoteAnswer = { choice: Choice; note?: string } | { answers: string[][] };

/** What a person sends to an agent. invalid: its photo cannot be used. */
export type Reply = { id: string; kind: "text" | "stop" | "cancel"; text: string; photo: Buffer | null } | { id: string; kind: "invalid" };

/** by: the paired remote that holds the place. why: what is wrong with the connection. asleep: it was asked and did not answer. */
export interface RemoteState { on: boolean; broker: "up" | "down" | "none"; why: Why | ""; online: boolean; mode: "sofa" | "desk"; asleep: boolean; by?: { pid: string; name: string } | null }

/** A remote paired with this computer. far: the id of its device; times in ms. */
export interface Pair { pid: string; key: Buffer; far: string; name: string; device: string; since: number; seen: number }

/** One line of the last exchange. */
export interface Item { k: "you" | "assistant"; t: string }
export interface Session {
  /** One part of a topic: up to 63 bytes without / + #. */
  id: string;
  agent: "claude" | "codex";
  cwd: string;
  client: string;
  state: "idle" | "running" | "waiting";
  summary: string;
  items: Item[];
  /** When it was last active (seconds), if that was before now. */
  at?: number;
  can: { approval: boolean; questions: boolean; reply: boolean; stop: boolean; photo: boolean };
}
export type ReplyState = "received" | "queued" | "delivered" | "stopping" | "stopped" | "ignored" | "cancelled" | "failed";

/** Writing down what is said, on this computer. Paths may begin with ~/. */
export interface VoiceSettings { on: boolean; program?: string; model?: string; language?: string; prompt?: string }
/** by: the computer that does it now. */
export interface VoiceState { state: "active" | "standby" | "unavailable" | "off"; why: "no-program" | "no-model" | "no-broker" | "measuring" | "failed" | ""; by: string | null }

/** How a pairing goes. near: whether remotes without a camera can find us. check: four digits that the remote shows as well (only by the code). */
export type Step = { step: "open"; near: boolean } | { step: "asked"; name: string; device: string; check: string } | { step: "done"; pid: string; name: string } | { step: "over"; why: string };
