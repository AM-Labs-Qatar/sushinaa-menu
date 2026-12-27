import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoPrintEnabled,
  autoPrintJobsFromPoll,
  unprintedNavCount,
} from "../src/ordering/live-auto-print";
import { claimAndPrintStaffOrder } from "../src/ordering/staff-punch-print";

test('a fresh browser never auto-prints: only a stored "true" turns it on', () => {
  assert.equal(autoPrintEnabled(null), false);
  assert.equal(autoPrintEnabled(""), false);
  assert.equal(autoPrintEnabled("false"), false);
  assert.equal(autoPrintEnabled("true"), true);
});

test("Staff Punch skips the print claim on a fresh browser", async () => {
  let calls = 0;
  const result = await claimAndPrintStaffOrder("SU-7", {
    storedPreference: null,
    fetchFn: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
    printFn: async () => {
      calls += 1;
    },
  });
  assert.equal(result, "skipped");
  assert.equal(calls, 0);
});

test("shell auto-print jobs come from the Live orders poll, narrowed to the selected branch", () => {
  const body = {
    autoPrint: [
      { id: "SU-1", branchId: "down-town" },
      { id: "SU-3", branchId: "al-thumama" },
    ],
    amendedAutoPrint: [
      {
        id: "SU-2",
        branchId: "down-town",
        amendedAt: "2026-10-23T12:00:00.000Z",
      },
    ],
  };
  assert.deepEqual(
    autoPrintJobsFromPoll(body).map((job) => job.key),
    ["auto:SU-1", "auto:SU-3", "amended:SU-2:2026-10-23T12:00:00.000Z"],
  );
  assert.deepEqual(
    autoPrintJobsFromPoll(body, "down-town").map((job) => job.key),
    ["auto:SU-1", "amended:SU-2:2026-10-23T12:00:00.000Z"],
  );
});

test("Live Orders nav shows the unprinted count while staff are on another section", () => {
  assert.equal(unprintedNavCount("NewOrder", 3), 3);
  assert.equal(unprintedNavCount("Shifts", 1), 1);
  assert.equal(unprintedNavCount("Orders", 4), 0);
  assert.equal(unprintedNavCount("NewOrder", 0), 0);
});

test("Staff Punch print claim failure is reported so the screen can retry", async () => {
  const failed = await claimAndPrintStaffOrder("SU-9", {
    storedPreference: "true",
    fetchFn: async () =>
      new Response(JSON.stringify({ code: "PRINT_FAILED" }), { status: 500 }),
    printFn: async () => undefined,
  });
  assert.equal(failed, "failed");

  let prints = 0;
  const retried = await claimAndPrintStaffOrder("SU-9", {
    storedPreference: "true",
    fetchFn: async (url) => {
      if (String(url).endsWith("/print")) {
        return new Response(JSON.stringify({ claimId: "claim-1" }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    printFn: async () => {
      prints += 1;
    },
  });
  assert.equal(retried, "printed");
  assert.equal(prints, 1);
});

test("Staff Punch iframe print failure is reported and releases the print claim", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const result = await claimAndPrintStaffOrder("SU-8", {
    storedPreference: "true",
    fetchFn: async (url, init) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ claimId: "claim-2" }), {
        status: 200,
      });
    },
    printFn: async () => {
      throw new Error("iframe print failed");
    },
  });
  assert.equal(result, "failed");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/staff/orders/SU-8/print", "/api/staff/orders/SU-8/print/release"],
  );
  assert.deepEqual(JSON.parse(calls[1].body), { claimId: "claim-2" });
});

test("Staff Punch /print/done failure releases the print claim", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const result = await claimAndPrintStaffOrder("SU-10", {
    storedPreference: "true",
    fetchFn: async (url, init) => {
      const target = String(url);
      calls.push({ url: target, body: String(init?.body ?? "") });
      if (target.endsWith("/print"))
        return new Response(JSON.stringify({ claimId: "claim-3" }), {
          status: 200,
        });
      if (target.endsWith("/print/done"))
        return new Response("{}", { status: 500 });
      return new Response(JSON.stringify({ released: true }), { status: 200 });
    },
    printFn: async () => undefined,
  });
  assert.equal(result, "failed");
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "/api/staff/orders/SU-10/print",
      "/api/staff/orders/SU-10/print/done",
      "/api/staff/orders/SU-10/print/release",
    ],
  );
  assert.deepEqual(JSON.parse(calls[2].body), { claimId: "claim-3" });
});
