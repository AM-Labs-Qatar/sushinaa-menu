/** Staff Punch auto-prints only on a device that explicitly turned Auto-print on (stored "true"). */
export function staffPunchAutoPrintEnabled(stored: string | null): boolean {
  return stored === 'true';
}
