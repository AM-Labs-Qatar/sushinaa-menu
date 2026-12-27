import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearStaffPunchCart,
  readStaffPunchCart,
  writeStaffPunchCart,
  type PunchStorage,
} from "../src/ordering/staff-punch-cart";

function memoryStorage(): PunchStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

test("Staff Punch cart and idempotency key survive a remount or reload", () => {
  const storage = memoryStorage();
  writeStaffPunchCart(
    "down-town",
    {
      lines: [
        {
          key: "L1",
          dishId: "burger",
          selection: {},
          quantity: 2,
          note: "no onion",
          unitMinor: 4000,
        },
      ],
      plate: "Q12345",
      phone: "55551234",
      couponCode: "",
      attempt: { body: '{"plate":"Q12345"}', key: "abc123" },
    },
    storage,
  );

  const remounted = readStaffPunchCart("down-town", storage);
  assert.equal(remounted.lines[0]?.quantity, 2);
  assert.equal(remounted.plate, "Q12345");
  assert.equal(remounted.attempt?.key, "abc123");

  const reloaded = readStaffPunchCart("down-town", storage);
  assert.equal(reloaded.attempt?.key, remounted.attempt?.key);
  assert.equal(readStaffPunchCart("west-bay", storage).lines.length, 0);
});

test("Staff Punch cart clears only after a confirmed place or an explicit clear", () => {
  const storage = memoryStorage();
  writeStaffPunchCart(
    "down-town",
    {
      lines: [
        {
          key: "L1",
          dishId: "burger",
          selection: {},
          quantity: 1,
          note: "",
          unitMinor: 4000,
        },
      ],
      plate: "Q1",
      phone: "",
      couponCode: "",
      attempt: { body: "{}", key: "keep-me" },
    },
    storage,
  );
  assert.equal(
    readStaffPunchCart("down-town", storage).attempt?.key,
    "keep-me",
  );
  clearStaffPunchCart("down-town", storage);
  assert.equal(readStaffPunchCart("down-town", storage).lines.length, 0);
  assert.equal(readStaffPunchCart("down-town", storage).attempt, null);
});
