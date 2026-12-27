/** Whether a kitchen auto-print job should leave the Live Orders seen set. */
export function shouldMarkAutoPrintSeen(
  status: number,
  code?: string,
): boolean {
  if (status === 404) return true;
  // In-progress claims expire; keep the job eligible so packing can finish later.
  if (status === 409 && code === "ALREADY_PRINTED") return true;
  return false;
}
