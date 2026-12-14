"use client";

import { useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { isWaking, subscribeWaking } from "@/lib/serverStatus";

/** Shown only while a request is slow because the backend is waking from sleep (see lib/serverStatus.ts). */
export function ServerWakeBanner() {
  const waking = useSyncExternalStore(subscribeWaking, isWaking, () => false);
  if (!waking) return null;
  return (
    <div role="status" className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-xl border border-blue-200 bg-white px-4 py-3 shadow-lg shadow-blue-100">
      <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" />
      <div>
        <p className="text-sm font-medium text-slate-800">Waking up the server, this can take up to a minute…</p>
        <p className="text-[11px] text-slate-500">It goes to sleep when nobody has used it for a while. After this, pages load normally.</p>
      </div>
    </div>
  );
}
