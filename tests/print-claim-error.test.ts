import assert from "node:assert/strict";
import { test } from "node:test";
import {
  printClaimError,
  printErrorCode,
} from "../src/ordering/print-claim-error";

test("a 409 PRINT_IN_PROGRESS claim is reported as in progress on another device", () => {
  assert.equal(printClaimError(409, "PRINT_IN_PROGRESS"), "PRINT_IN_PROGRESS");
  assert.equal(
    printErrorCode(new Error(printClaimError(409, "PRINT_IN_PROGRESS"))),
    "PRINT_IN_PROGRESS",
  );
});

test("every other claim failure stays PRINT_FAILED", () => {
  assert.equal(printClaimError(409, "ALREADY_PRINTED"), "PRINT_FAILED");
  assert.equal(printClaimError(409), "PRINT_FAILED");
  assert.equal(printClaimError(500, "PRINT_IN_PROGRESS"), "PRINT_FAILED");
  assert.equal(printClaimError(503, "TEMPORARILY_UNAVAILABLE"), "PRINT_FAILED");
  assert.equal(printErrorCode(new Error("PRINT_FAILED")), "PRINT_FAILED");
  assert.equal(printErrorCode(new SyntaxError("bad json")), "PRINT_FAILED");
  assert.equal(printErrorCode("PRINT_IN_PROGRESS"), "PRINT_FAILED");
});
