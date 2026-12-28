// What an agent asks, as the hub hands it to the office, the editor's extension and the remote.

export type Choice = "allow" | "allow_session" | "deny" | "deny_note" | "deny_stop";

export type Place = "office" | "remote";

export interface Question {
  header: string;
  question: string;
  multi: boolean;
  /** Own words are taken too. */
  freeText: boolean;
  options: { label: string; description: string }[];
}

export interface Ask {
  /** New for every ask; an answer names it. */
  id: string;
  /** Who can answer it now. */
  at: Place;
  kind: "approval" | "question";
  app: "claude-code" | "codex";
  /** The name of the tool that asks. */
  tool: string;
  /** pid: the agent's process. terminal, and chat of a bot: what its environment says, which a program it starts inherits. */
  origin: { terminal: string | null; chat: string | null; pid: number | null; cwd: string; session: string };
  /** What will be done: the command, or the file and its change. */
  runs: { label: string; text: string }[];
  /** The agent's own words about it. */
  says: string;
  /** Every other parameter, as given. */
  more: { name: string; value: string }[];
  /** What "allow_session" allows from then on. mode: the agent's permission mode changes to it. */
  rules: { kind: "rule" | "folder" | "mode"; text: string }[];
  /** Something was too long to show: it cannot be allowed here. */
  cut: boolean;
  choices: Choice[];
  questions: Question[];
  /** The agent does not wait for it: it stands in its last words, and any message answers it. */
  later?: boolean;
  /** How long it waits where it is (ms since 1970). From the remote it goes to the office then, from there to the agent's own dialog. */
  until: number;
  /** The agent waits no longer than this; missing: than `until`. */
  last?: number;
}

export type Answer = { choice: Choice; note?: string } | { answers: string[][] };
export type End = "answered" | "released" | "gone";
export type AnswerResult = { ok: true } | { ok: false; reason: "gone" | "late" | "not-offered" | "undelivered" };
/** Gives the agent its answer; null: it shall ask in its own dialog. true: it has taken it. */
export type Deliver = (answer: Answer | null) => Promise<boolean>;
