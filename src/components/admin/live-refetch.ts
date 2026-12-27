/** A poll that finds nothing still refetches the Live orders list at this interval. */
export const LIVE_SAFETY_REFRESH_MS = 30_000;

export type LivePoll = {
  newOrders: number;
  arrived: number;
  amended: number;
  cursorMoved: boolean;
};

/**
 * Decides when a Live orders poll must refetch the list. Quiet polls skip it.
 * Status changes and voids from another device do not show in the poll counts, so the
 * SSE `kitchen` event marks the list stale, and a safety refresh covers SSE gaps
 * (reconnects every ~55 s, dropped streams).
 */
export function createLiveRefetchGate(now: () => number = Date.now) {
  let stale = false;
  let last = now();
  return {
    markKitchenEvent() {
      stale = true;
    },
    shouldRefetch(poll: LivePoll) {
      const due =
        stale ||
        poll.newOrders > 0 ||
        poll.arrived > 0 ||
        poll.amended > 0 ||
        poll.cursorMoved ||
        now() - last >= LIVE_SAFETY_REFRESH_MS;
      if (due) {
        stale = false;
        last = now();
      }
      return due;
    },
  };
}
