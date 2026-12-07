export {
  DEFAULT_ORDER_RETENTION_DAYS,
  MAX_ORDER_RETENTION_DAYS,
  orderRetentionDays,
  retentionCutoffIso,
} from './retention';

/** Auto-print ignores printable orders older than this. Manual print stays available. */
export const AUTO_PRINT_WINDOW_MS = 2 * 60 * 60 * 1000;
