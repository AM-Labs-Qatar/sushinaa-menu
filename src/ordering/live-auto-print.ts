export const AUTO_PRINT_STORAGE_KEY = "sushinaa-auto-print";
/** Same-tab signal after a toggle; `storage` events only reach other tabs. */
export const AUTO_PRINT_EVENT = "sushinaa-auto-print";

export type AutoPrintJob = {
  id: string;
  mode: "auto" | "amended";
  key: string;
};

/** One device preference for Live orders, Staff Punch and the shell: a fresh tablet never auto-prints while showing Off. */
export function autoPrintEnabled(stored: string | null): boolean {
  return stored === "true";
}

type AutoPrintRow = { id: string; branchId?: string };

/** Print jobs from a Live orders poll, narrowed to the branch the shell has selected ('' = every branch in scope). */
export function autoPrintJobsFromPoll(
  body: {
    autoPrint?: readonly AutoPrintRow[];
    amendedAutoPrint?: readonly (AutoPrintRow & {
      amendedAt?: string | null;
    })[];
  },
  branch = "",
): AutoPrintJob[] {
  const inBranch = (row: AutoPrintRow) => !branch || row.branchId === branch;
  return [
    ...(body.autoPrint ?? []).filter(inBranch).map((row): AutoPrintJob => ({
      id: row.id,
      mode: "auto",
      key: `auto:${row.id}`,
    })),
    ...(body.amendedAutoPrint ?? [])
      .filter(inBranch)
      .map((row): AutoPrintJob => ({
        id: row.id,
        mode: "amended",
        key: `amended:${row.id}:${row.amendedAt ?? ""}`,
      })),
  ];
}

/** Unprinted count on Live Orders nav while staff are elsewhere. */
export function unprintedNavCount(
  section: string,
  unprintedCount: number,
): number {
  if (section === "Orders") return 0;
  return unprintedCount > 0 ? unprintedCount : 0;
}
