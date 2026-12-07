/**
 * Browser return after Sadad callback: only a paid + settled fact recovers the
 * receipt. Late paid facts must not use ?pay=failed (customer was charged).
 */
export function callbackReturnKind(
  outcome: string,
  result:
    | { settled?: boolean; alreadyPaid?: boolean; latePaid?: boolean }
    | { applied: false; reason?: string },
): 'paid' | 'failed' | 'received' {
  if ('latePaid' in result && result.latePaid) return 'received';
  if (!('settled' in result) && !('alreadyPaid' in result)) return 'failed';
  if (outcome === 'paid' && (Boolean(result.settled) || Boolean(result.alreadyPaid))) return 'paid';
  return 'failed';
}
