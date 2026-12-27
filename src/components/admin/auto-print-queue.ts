"use client";
import { useCallback, useEffect, useRef } from "react";
import { shouldMarkAutoPrintSeen } from "@/ordering/auto-print-seen";
import {
  AUTO_PRINT_STORAGE_KEY,
  autoPrintEnabled,
  autoPrintJobsFromPoll,
  type AutoPrintJob,
} from "@/ordering/live-auto-print";
import { printKitchenCopies } from "./print-ticket";

export type AutoPrintPoll = Parameters<typeof autoPrintJobsFromPoll>[0];

function enabled() {
  try {
    return autoPrintEnabled(localStorage.getItem(AUTO_PRINT_STORAGE_KEY));
  } catch {
    return false;
  }
}

/**
 * Shell-wide auto-print queue, fed by the Live orders poll so the admin shell
 * keeps one poller and one SSE connection on every section.
 */
export function useAutoPrintQueue(
  branch: string,
): (body: AutoPrintPoll) => void {
  const branchRef = useRef(branch);
  useEffect(() => {
    branchRef.current = branch;
  }, [branch]);
  const state = useRef({
    seen: new Set<string>(),
    queue: [] as AutoPrintJob[],
    draining: false,
  });

  const drain = useCallback(async () => {
    const { seen, queue } = state.current;
    if (state.current.draining || !enabled() || queue.length === 0) return;
    state.current.draining = true;
    try {
      while (enabled() && queue.length) {
        const job = queue.shift()!;
        let claim: Response;
        try {
          claim = await fetch(`/api/staff/orders/${job.id}/print`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: job.mode }),
          });
        } catch {
          continue;
        }
        if (!claim.ok) {
          const body = (await claim.json().catch(() => ({}))) as {
            code?: string;
          };
          if (shouldMarkAutoPrintSeen(claim.status, body.code))
            seen.add(job.key);
          continue;
        }
        const { claimId } = (await claim.json()) as { claimId: string };
        try {
          await printKitchenCopies(job.id);
          const done = await fetch(`/api/staff/orders/${job.id}/print/done`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ claimId }),
          });
          if (done.ok) seen.add(job.key);
        } catch {
          /* Claim expires so a later poll can retry. */
        }
      }
    } finally {
      state.current.draining = false;
    }
  }, []);

  return useCallback(
    (body: AutoPrintPoll) => {
      if (!enabled()) return;
      const { seen, queue } = state.current;
      for (const job of autoPrintJobsFromPoll(body, branchRef.current)) {
        if (seen.has(job.key) || queue.some((item) => item.key === job.key))
          continue;
        queue.push(job);
      }
      void drain();
    },
    [drain],
  );
}
