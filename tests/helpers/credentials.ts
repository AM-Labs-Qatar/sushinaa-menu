import { randomUUID } from 'node:crypto';

/** A fresh password for a test user. Never write one out in a test: generate it each run. */
export function testPassword() {
  return `pw-${randomUUID()}`;
}
