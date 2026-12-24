'use client';
import { useEffect, useRef } from 'react';
import { shouldMarkAutoPrintSeen } from '@/ordering/auto-print-seen';
import {
  AUTO_PRINT_STORAGE_KEY,
  autoPrintJobsFromPoll,
  liveOrdersAutoPrintEnabled,
  shouldRunShellAutoPrint,
  type AutoPrintJob,
} from '@/ordering/live-auto-print';
import { printKitchenCopies } from './print-ticket';
import { createOrderPoller } from './order-poller';
import { connectOrderEvents } from './order-events';

type PollBody = {
  autoPrint?: { id: string }[];
  amendedAutoPrint?: { id: string; amendedAt?: string | null }[];
  unprintedCount?: number;
  unchanged?: true;
};

export function AdminAutoPrint({
  branch,
  approvalToken,
  onUnprinted,
}: {
  branch: string;
  approvalToken?: string;
  onUnprinted: (count: number) => void;
}) {
  const onUnprintedRef = useRef(onUnprinted);
  useEffect(() => { onUnprintedRef.current = onUnprinted; }, [onUnprinted]);

  useEffect(() => {
    let live = true;
    const seen = new Set<string>();
    const queue: AutoPrintJob[] = [];
    let draining = false;

    const enabled = () => {
      try {
        return shouldRunShellAutoPrint(liveOrdersAutoPrintEnabled(localStorage.getItem(AUTO_PRINT_STORAGE_KEY)));
      } catch {
        return shouldRunShellAutoPrint(liveOrdersAutoPrintEnabled(null));
      }
    };

    const drain = async () => {
      if (draining || !enabled() || queue.length === 0) return;
      draining = true;
      try {
        while (enabled() && queue.length) {
          const job = queue.shift()!;
          let claim: Response;
          try {
            claim = await fetch(`/api/staff/orders/${job.id}/print`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ mode: job.mode }),
            });
          } catch {
            continue;
          }
          if (!claim.ok) {
            const body = await claim.json().catch(() => ({})) as { code?: string };
            if (shouldMarkAutoPrintSeen(claim.status, body.code)) seen.add(job.key);
            continue;
          }
          const { claimId } = await claim.json() as { claimId: string };
          try {
            await printKitchenCopies(job.id);
            const done = await fetch(`/api/staff/orders/${job.id}/print/done`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ claimId }),
            });
            if (done.ok) seen.add(job.key);
          } catch {
            /* Claim expires so a later poll can retry. */
          }
        }
      } finally {
        draining = false;
      }
    };

    const enqueue = (jobs: AutoPrintJob[]) => {
      if (!enabled()) return;
      for (const job of jobs) {
        if (seen.has(job.key) || queue.some((item) => item.key === job.key)) continue;
        queue.push(job);
      }
      void drain();
    };

    const poller = createOrderPoller({
      hidden: () => false,
      background: () => document.hidden,
      onUnauthorized: () => undefined,
      poll: async () => {
        try {
          const params = new URLSearchParams({ limit: '1', view: 'active' });
          if (branch) params.set('branch', branch);
          const headers: HeadersInit = approvalToken ? { 'x-supervisor-approval': approvalToken } : {};
          const response = await fetch(`/api/admin/orders?${params}`, { cache: 'no-store', headers });
          if (response.status === 401) return 'unauthorized';
          const body = await response.json() as PollBody;
          if (!response.ok) return 'fail';
          if (!live) return 'ok';
          if ('unchanged' in body && body.unchanged) return 'unchanged';
          onUnprintedRef.current(body.unprintedCount ?? 0);
          enqueue(autoPrintJobsFromPoll(body));
          return 'ok';
        } catch {
          return 'fail';
        }
      },
    });

    const events = connectOrderEvents({ onEvent: () => { if (live) poller.wake(); } });
    const onStorage = () => { if (enabled()) poller.wake(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('sushinaa-auto-print', onStorage);
    void poller.start();
    return () => {
      live = false;
      events.stop();
      poller.stop();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('sushinaa-auto-print', onStorage);
    };
  }, [approvalToken, branch]);

  return null;
}
