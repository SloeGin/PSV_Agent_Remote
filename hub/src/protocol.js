// @ts-check
// Numbers and names that the hub, its hook and its clients share.

/** Raised when a client of the last version could misread a message. */
export const PROTOCOL = 2;
/** A client has this long to say that it shows an ask. */
export const CONFIRM_MS = 1000;
/** No answer is taken this close to an ask's end: the agent may already have gone on. */
export const LAST_MS = 5000;
/** An ask with less time than this does not move any more. */
export const MOVE_MS = 10_000;
/** How long an ask waits where it is, at the remote or at the office. */
export const WAIT_MS = 120_000;
/** How long an agent's hook is held at most: what the remote let run out still has its time at the office. */
export const HOLD_MS = 2 * WAIT_MS;
/** A held hook hears from the hub this often; it gives up after three times as long. */
export const BEAT_MS = 1000;
/** The same for a hook that listens, which waits for hours. */
export const LISTEN_BEAT_MS = 2000;
/** How often a hub checks that its socket is still its own. */
export const CHECK_MS = 5000;
/** The longest event that is read. */
export const MAX_EVENT = 4 << 20;
/** A finished tool brings its result along. */
export const MAX_STATUS = 32 << 20;

/** Whether a program (its version, and when it was built) is newer than another.
 * @param {{ version: string, built: number }} a @param {{ version: string, built: number }} b */
export function newer(a, b) {
  const x = a.version.split(".").map(Number), y = b.version.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return a.built > b.built;
}
