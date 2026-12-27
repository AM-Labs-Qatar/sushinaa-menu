import { terminalStatuses } from "@/ordering/status";

export function closeLiveDetailOnRefresh(
  status: string,
  closeOnTerminal: boolean,
  holdForPrintFailure = false,
) {
  if (holdForPrintFailure) return false;
  return (
    closeOnTerminal && (terminalStatuses as readonly string[]).includes(status)
  );
}

/** Live Collect may close only after settlement print succeeds (or was skipped). */
export function closeLiveDetailAfterCollect(
  closeOnTerminal: boolean,
  settlementPrintOk: boolean,
) {
  return closeOnTerminal && settlementPrintOk;
}
