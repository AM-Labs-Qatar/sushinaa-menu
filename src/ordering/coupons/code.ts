import { randomInt } from 'node:crypto';
import { MANUAL_CODE, normalizeCode } from './link';
import { CouponError } from './types';

export { normalizeCode };

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function validateManualCode(raw: string): string {
  const code = normalizeCode(raw);
  if (!MANUAL_CODE.test(code)) throw new CouponError('INVALID_CODE');
  return code;
}

export function generateCode(): string {
  let body = '';
  for (let i = 0; i < 8; i++) body += ALPHABET[randomInt(ALPHABET.length)];
  return `${body.slice(0, 4)}-${body.slice(4)}`;
}
