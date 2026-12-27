import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatOrderArrival,
  formatQatarDateTime,
  isoFromQatarDateTime,
  qatarDateTimeParts,
  qatarEndOfDay,
} from "../src/lib/datetime";

test("Qatar date and time round-trip to the same instant the summary shows", () => {
  const iso = isoFromQatarDateTime("2026-12-31", "23:59");
  assert.equal(iso, "2026-12-31T20:59:00.000Z");
  assert.deepEqual(qatarDateTimeParts(iso), {
    date: "2026-12-31",
    time: "23:59",
  });
  assert.equal(formatQatarDateTime(iso), "31-12-2026 11:59 pm");
});

test("Tonight uses Qatar 23:59, not the machine zone", () => {
  const now = new Date("2026-12-24T22:30:00.000Z");
  assert.deepEqual(qatarDateTimeParts(now), {
    date: "2026-12-25",
    time: "01:30",
  });
  assert.deepEqual(qatarEndOfDay(0, now), {
    date: "2026-12-25",
    time: "23:59",
  });
  assert.equal(
    isoFromQatarDateTime("2026-12-25", "23:59"),
    "2026-12-25T20:59:00.000Z",
  );
});

test("Live orders arrival stamps use Qatar today versus earlier days in English and Arabic", () => {
  const now = "2026-12-25T17:30:00.000Z";
  const today = "2026-12-25T17:14:00.000Z";
  const earlier = "2026-12-24T17:14:00.000Z";

  assert.equal(formatOrderArrival(today, now, "en", "list"), "8:14 pm");
  assert.equal(
    formatOrderArrival(today, now, "en", "detail"),
    "Today, 8:14 pm",
  );
  assert.equal(
    formatOrderArrival(earlier, now, "en", "list"),
    "24 Dec, 8:14 pm",
  );
  assert.equal(
    formatOrderArrival(earlier, now, "en", "detail"),
    "24 Dec, 8:14 pm",
  );

  assert.equal(formatOrderArrival(today, now, "ar", "list"), "8:14 م");
  assert.equal(formatOrderArrival(today, now, "ar", "detail"), "اليوم، 8:14 م");
  assert.equal(
    formatOrderArrival(earlier, now, "ar", "list"),
    "24 ديسمبر، 8:14 م",
  );
  assert.equal(
    formatOrderArrival(earlier, now, "ar", "detail"),
    "24 ديسمبر، 8:14 م",
  );
});

test("Arrival today follows the Qatar calendar across midnight UTC and 3am Qatar", () => {
  const now = "2026-12-25T00:00:00.000Z";
  const stillYesterdayInQatar = "2026-12-24T20:59:00.000Z";
  const qatarMidnight = "2026-12-24T21:00:00.000Z";
  const threeAmQatar = "2026-12-25T00:00:00.000Z";

  assert.equal(
    formatOrderArrival(stillYesterdayInQatar, now, "en", "list"),
    "24 Dec, 11:59 pm",
  );
  assert.equal(
    formatOrderArrival(stillYesterdayInQatar, now, "en", "detail"),
    "24 Dec, 11:59 pm",
  );
  assert.equal(
    formatOrderArrival(qatarMidnight, now, "en", "list"),
    "12:00 am",
  );
  assert.equal(
    formatOrderArrival(qatarMidnight, now, "en", "detail"),
    "Today, 12:00 am",
  );
  assert.equal(formatOrderArrival(threeAmQatar, now, "en", "list"), "3:00 am");
  assert.equal(
    formatOrderArrival(threeAmQatar, now, "ar", "detail"),
    "اليوم، 3:00 ص",
  );
  assert.equal(
    formatOrderArrival(stillYesterdayInQatar, now, "ar", "list"),
    "24 ديسمبر، 11:59 م",
  );
});

test("isoFromQatarDateTime rejects rolled-over dates, out-of-range times, and malformed strings", () => {
  assert.equal(isoFromQatarDateTime("2026-02-30", "12:00"), "");
  assert.equal(isoFromQatarDateTime("2026-12-31", "25:00"), "");
  assert.equal(isoFromQatarDateTime("2026-12-31", "12:60"), "");
  assert.equal(isoFromQatarDateTime("not-a-date", "12:00"), "");
  assert.equal(isoFromQatarDateTime("2026/12/31", "12:00"), "");
  assert.equal(isoFromQatarDateTime("2026-12-31", "9:00"), "");
  assert.equal(isoFromQatarDateTime("", "12:00"), "");
  assert.equal(isoFromQatarDateTime("2026-12-31", ""), "");
});
