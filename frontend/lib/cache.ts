"use client";

/**
 * A small client-side cache shared by every page, so navigating back to a page or switching a filter
 * shows what was already loaded instantly instead of a spinner.
 *
 * - Data lives in module memory, so it survives client-side navigation (it resets on a full reload).
 * - Stale-while-revalidate: cached data is shown at once; if it is older than `maxAgeMs`, a fresh copy
 *   loads in the background and replaces it.
 * - Requests for the same key are de-duplicated.
 * - After a change (sync, delete, a new screening run), pages call `setCached` or `invalidate`.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";

type Entry = { data?: unknown; error?: string; at: number; stale: boolean; fetching: boolean };

const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const subscribers = new Set<() => void>();

function put(key: string, patch: Partial<Entry>) {
  const prev = store.get(key) ?? { at: 0, stale: false, fetching: false };
  store.set(key, { ...prev, ...patch }); // replaced, never mutated, so snapshots compare correctly
  subscribers.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Request failed.");

/** Fetch into the cache (de-duplicated). Keeps any existing data visible while it loads. */
export function load<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  put(key, { fetching: true });
  const p = fetcher()
    .then((data) => {
      put(key, { data, error: undefined, at: Date.now(), stale: false, fetching: false });
      return data;
    })
    .catch((e) => {
      put(key, { error: message(e), at: Date.now(), stale: false, fetching: false });
      throw e;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Replace cached data directly, e.g. with the result of an action. */
export function setCached<T>(key: string, data: T | ((prev: T | undefined) => T)) {
  const prev = store.get(key)?.data as T | undefined;
  const next = typeof data === "function" ? (data as (p: T | undefined) => T)(prev) : data;
  put(key, { data: next, error: undefined, at: Date.now(), stale: false });
}

/** Mark every key starting with `prefix` as out of date; pages showing it reload it in the background. */
export function invalidate(prefix: string) {
  for (const key of store.keys()) if (key.startsWith(prefix)) put(key, { stale: true });
}

export function isCached(key: string) {
  return store.get(key)?.data !== undefined;
}

/**
 * Read `key` from the cache, loading it if missing or older than `maxAgeMs`.
 * `loading` is true only when there is nothing to show yet; background refreshes don't flash a spinner.
 */
export function useCached<T>(key: string | null, fetcher: () => Promise<T>, maxAgeMs = 30_000) {
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  const entry = useSyncExternalStore(subscribe, () => (key ? store.get(key) : undefined), () => undefined);
  const stale = entry?.stale ?? false;

  useEffect(() => {
    if (!key) return;
    const e = store.get(key);
    if (!e || e.stale || (!e.fetching && Date.now() - e.at > maxAgeMs)) {
      load(key, () => fetcherRef.current()).catch(() => {});
    }
  }, [key, stale, maxAgeMs]);

  return {
    data: entry?.data as T | undefined,
    error: entry?.data === undefined ? entry?.error : undefined,
    loading: !!key && entry?.data === undefined && !entry?.error,
    refreshing: !!entry?.fetching,
  };
}

// ── Cache keys used across pages ───────────────────────────────────────────────

export const keys = {
  patients: "patients",
  samples: "samples",
  patient: (id: string) => `patient:${id}`,
  suggested: (region: string) => `screening:suggested:${region}`,
  screeningRuns: "screening:runs",
  preview: (trialId: string) => `screening:preview:${trialId}`,
  run: (trialId: string) => `screening:run:${trialId}`,
  candidates: "candidates",
  monitor: "monitor",
  alerts: "alerts",
};

/** The set of patients changed (sync, add, delete): every list and screening preview depends on it. */
export function patientsChanged() {
  invalidate(keys.patients);
  invalidate("screening:");
  invalidate(keys.candidates);
  invalidate(keys.monitor);
  invalidate(keys.alerts);
}

/** A candidate was added or moved: lists, screening results and patient records show their status. */
export function candidatesChanged() {
  invalidate(keys.candidates);
  invalidate("screening:run:");
  invalidate("patient:");
  invalidate(keys.monitor);
}
