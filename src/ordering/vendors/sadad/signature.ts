import { createHash } from "node:crypto";

/**
 * Sadad WebCheckout signature: secret + alphabetically sorted field values
 * (excluding productdetail / signature / checksumhash), SHA-256 hex.
 * Pure: no env, no I/O.
 */
export function sadadSignature(
  secretKey: string,
  fields: Record<string, string>,
) {
  const skip = new Set(["productdetail", "signature", "checksumhash"]);
  const keys = Object.keys(fields)
    .filter((key) => !skip.has(key) && !key.startsWith("productdetail"))
    .sort();
  const plain = secretKey + keys.map((key) => fields[key]).join("");
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

/** Constant-time compare of hex digests; hex case is ignored (Sadad documents uppercase, sends lowercase). */
export function signaturesMatch(expected: string, actual: string) {
  if (!expected || !actual || expected.length !== actual.length) return false;
  const want = expected.toLowerCase();
  const got = actual.toLowerCase();
  let diff = 0;
  for (let i = 0; i < want.length; i++)
    diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
