export const AUTO_PRINT_STORAGE_KEY = 'sushinaa-auto-print';

export type AutoPrintJob = { id: string; mode: 'auto' | 'amended'; key: string };

/** Live Orders auto-print stays on unless this device stored "false". */
export function liveOrdersAutoPrintEnabled(stored: string | null): boolean {
  return stored !== 'false';
}

/** Shell auto-print runs on every admin section, including Staff Punch. */
export function shouldRunShellAutoPrint(enabled: boolean): boolean {
  return enabled;
}

export function autoPrintJobsFromPoll(body: {
  autoPrint?: readonly { id: string }[];
  amendedAutoPrint?: readonly { id: string; amendedAt?: string | null }[];
}): AutoPrintJob[] {
  return [
    ...(body.autoPrint ?? []).map((row): AutoPrintJob => ({ id: row.id, mode: 'auto', key: `auto:${row.id}` })),
    ...(body.amendedAutoPrint ?? []).map((row): AutoPrintJob => ({
      id: row.id,
      mode: 'amended',
      key: `amended:${row.id}:${row.amendedAt ?? ''}`,
    })),
  ];
}

/** Unprinted count on Live Orders nav while staff are elsewhere. */
export function unprintedNavCount(section: string, unprintedCount: number): number {
  if (section === 'Orders') return 0;
  return unprintedCount > 0 ? unprintedCount : 0;
}
