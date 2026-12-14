// Detects a sleeping backend so the UI can say so, instead of spinning silently.
//
// The backend (Render free tier) sleeps after 15 idle minutes and takes up to a minute to wake.
// A request counts as "waking the server" only when both are true:
//   - we haven't had any response from the server in the last 14 minutes (so it may be asleep), and
//   - the request has been pending for more than a few seconds.
// Once any response arrives, the server is known to be awake and normal loads never show the message.

const SLOW_MS = 4_000;
const AWAKE_FOR_MS = 14 * 60_000;

let lastResponseAt = 0;
const pending = new Set<number>(); // start times of requests made while the server may be asleep
let waking = false;
const listeners = new Set<() => void>();

function recompute() {
  const now = Date.now();
  const next = [...pending].some((t) => now - t >= SLOW_MS);
  if (next !== waking) {
    waking = next;
    listeners.forEach((l) => l());
  }
}

/**
 * fetch() that records when the server last answered. With `watch`, a slow request made while the server
 * may be asleep raises the "waking up" state. Use `watch` only for requests that are normally quick (GETs),
 * not for long AI runs, which are slow for their own reasons.
 */
export async function serverFetch(url: string, init?: RequestInit, watch = false): Promise<Response> {
  if (!watch || Date.now() - lastResponseAt < AWAKE_FOR_MS) {
    const res = await fetch(url, init);
    lastResponseAt = Date.now();
    return res;
  }
  const started = Date.now();
  pending.add(started);
  const timer = setTimeout(recompute, SLOW_MS);
  try {
    const res = await fetch(url, init);
    lastResponseAt = Date.now(); // any answer, even an error status, means the server is up
    return res;
  } finally {
    pending.delete(started);
    clearTimeout(timer);
    recompute();
  }
}

export function subscribeWaking(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const isWaking = () => waking;
