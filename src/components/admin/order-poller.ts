/** Fallback when the SSE wake channel is down. Healthy polls stay short. */
export const POLL_OK_MS = 2_000;
/** After this many unchanged polls in a row (about 30 s), poll less often. An SSE wake still polls at once. */
export const POLL_IDLE_AFTER = 15;
export const POLL_IDLE_MS = 5_000;
/** Hidden tab: alerts still come through the SSE wake; the timed poll is only a fallback. */
export const POLL_BACKGROUND_MS = 10_000;
/** Claim expiry and the auto-print window change with time, not writes, so poll in full at least this often while tickets wait to print. */
export const POLL_FULL_MS = 30_000;
const POLL_BACKOFF_MS = [5_000, 15_000, 30_000] as const;

export type PollResult = "ok" | "unchanged" | "fail" | "unauthorized";

function pollDelay(failures: number, quiet: number, background: boolean) {
  if (failures > 0)
    return POLL_BACKOFF_MS[Math.min(failures, POLL_BACKOFF_MS.length) - 1];
  if (background) return POLL_BACKGROUND_MS;
  return quiet >= POLL_IDLE_AFTER ? POLL_IDLE_MS : POLL_OK_MS;
}

export function createOrderPoller(options: {
  hidden: () => boolean;
  /** Still polls, but at POLL_BACKGROUND_MS. */
  background?: () => boolean;
  poll: () => Promise<PollResult>;
  onUnauthorized: () => void;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clear?: (id: ReturnType<typeof setTimeout>) => void;
}) {
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = options.clear ?? ((id) => clearTimeout(id));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let quiet = 0;
  let running = false;
  let stopped = false;
  let pendingWake = false;

  async function tick() {
    if (stopped || options.hidden()) return;
    if (running) {
      pendingWake = true;
      return;
    }
    running = true;
    let result: PollResult = "fail";
    try {
      result = await options.poll();
    } catch {
      result = "fail";
    }
    running = false;
    if (stopped) return;
    if (result === "unauthorized") {
      stopped = true;
      if (timer !== undefined) clear(timer);
      options.onUnauthorized();
      return;
    }
    failures = result === "fail" ? failures + 1 : 0;
    quiet = result === "unchanged" ? quiet + 1 : 0;
    if (options.hidden() || stopped) return;
    if (timer !== undefined) clear(timer);
    if (pendingWake) {
      pendingWake = false;
      timer = schedule(() => {
        void tick();
      }, 0);
      return;
    }
    timer = schedule(
      () => {
        void tick();
      },
      pollDelay(failures, quiet, options.background?.() ?? false),
    );
  }

  return {
    start: () => tick(),
    wake: () => tick(),
    stop() {
      stopped = true;
      if (timer !== undefined) clear(timer);
    },
  };
}
