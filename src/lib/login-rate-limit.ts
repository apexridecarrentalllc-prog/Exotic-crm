/**
 * Limits repeated wrong passwords. After 5 failed sign-ins for the same email address, or 20 from the
 * same IP address, within WINDOW_MS, further attempts are refused until the lock ends. When no
 * address can be trusted (see clientIp) only the email limit applies: one counter shared by every
 * caller would let anyone lock all users out.
 *
 * The counters live in this server's memory. That is enough for a single instance (such as one Render
 * web service); with several instances each one counts separately, and a restart clears the counters.
 */
const MAX_FAILURES_PER_EMAIL = 5;
// Higher for an IP address, because several people can share one (an office behind one router).
const MAX_FAILURES_PER_IP = 20;
const UNKNOWN_IP = "unknown";
const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 10_000;
// Longest valid email address; keeps made-up, oversized ones from filling memory.
const MAX_EMAIL_LENGTH = 254;

type Entry = { failures: number; firstFailureAt: number; lockedUntil: number };
const entries = new Map<string, Entry>();

function emailKey(email: string): string {
  return `email:${email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH)}`;
}

function keysFor(email: string, ip: string): string[] {
  return ip === UNKNOWN_IP ? [emailKey(email)] : [emailKey(email), `ip:${ip}`];
}

function prune(now: number) {
  if (entries.size < MAX_TRACKED_KEYS) return;
  entries.forEach((e, key) => {
    if (e.lockedUntil < now && now - e.firstFailureAt > WINDOW_MS) entries.delete(key);
  });
}

// Attempts whose password is being checked right now, per key, and those waiting for one to finish.
const inFlight = new Map<string, number>();
let waiting: (() => void)[] = [];

function limitFor(key: string): number {
  return key.startsWith("ip:") ? MAX_FAILURES_PER_IP : MAX_FAILURES_PER_EMAIL;
}

function recentFailures(key: string, now: number): number {
  const entry = entries.get(key);
  return !entry || now - entry.firstFailureAt > WINDOW_MS ? 0 : entry.failures;
}

function addFailure(key: string, now: number) {
  const failures = recentFailures(key, now) + 1;
  const firstFailureAt = failures === 1 ? now : entries.get(key)!.firstFailureAt;
  const lockedUntil = failures >= limitFor(key) ? now + LOCK_MS : 0;
  entries.set(key, { failures, firstFailureAt, lockedUntil });
}

export type LoginAttempt = {
  /** Call exactly once: true = right password, false = wrong, null = could not be checked. */
  finish: (success: boolean | null) => void;
};

/**
 * Call before checking a password. Returns null while the email or IP address is locked.
 *
 * No more passwords are checked at once than there are failures left, so guesses sent together
 * cannot slip past the limit. Extra attempts WAIT for a result instead of being refused, so many
 * correct sign-ins arriving together all succeed.
 */
export async function beginLoginAttempt(email: string, ip: string): Promise<LoginAttempt | null> {
  const keys = keysFor(email, ip);
  for (;;) {
    const now = Date.now();
    if (keys.some((k) => (entries.get(k)?.lockedUntil ?? 0) > now)) return null;
    if (keys.every((k) => recentFailures(k, now) + (inFlight.get(k) ?? 0) < limitFor(k))) break;
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  keys.forEach((k) => inFlight.set(k, (inFlight.get(k) ?? 0) + 1));

  return {
    finish(success) {
      const now = Date.now();
      keys.forEach((k) => {
        const left = (inFlight.get(k) ?? 1) - 1;
        if (left > 0) inFlight.set(k, left);
        else inFlight.delete(k);
      });
      if (success === false) {
        prune(now);
        keys.forEach((k) => addFailure(k, now));
      }
      if (success === true) entries.delete(emailKey(email));
      const woken = waiting;
      waiting = [];
      woken.forEach((resolve) => resolve());
    },
  };
}

/**
 * The caller's IP address, only from a header that the caller cannot choose.
 * Render sits behind Cloudflare, which overwrites cf-connecting-ip. On other hosts set
 * CLIENT_IP_HEADER to the header your proxy overwrites. Without either, no address is used (there is
 * then no per-address limit): x-forwarded-for can be typed by anyone, so it is not believed.
 */
export function clientIp(headers: Headers | undefined | null): string {
  const trusted = process.env.CLIENT_IP_HEADER || (process.env.RENDER ? "cf-connecting-ip" : "");
  return (trusted && headers?.get(trusted)?.trim()) || UNKNOWN_IP;
}
