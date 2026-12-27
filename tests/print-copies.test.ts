import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isKitchenCopyRole,
  kitchenCopyBanner,
  settlementMethodLabel,
  SETTLEMENT_COPY_BANNER,
} from "../src/ordering/print-copies";
import {
  settlementAutoClaimPredicate,
  settlementManualClaimPredicate,
  settlementReprintClaimPredicate,
  settlementConfirmSetSql,
  settlementClaimSetSql,
  settlementPhase,
} from "../src/ordering/print-claim";

test("kitchen copy banners label Chef and Packing copies", () => {
  assert.equal(isKitchenCopyRole("kitchen"), true);
  assert.equal(isKitchenCopyRole("packing"), true);
  assert.equal(isKitchenCopyRole("settlement"), false);
  assert.match(kitchenCopyBanner("kitchen"), /Copy 1/);
  assert.match(kitchenCopyBanner("kitchen"), /Kitchen \/ Chef/);
  assert.match(kitchenCopyBanner("packing"), /Copy 2/);
  assert.match(kitchenCopyBanner("packing"), /Packing \/ Customer Bag/);
  assert.match(SETTLEMENT_COPY_BANNER, /Copy 3/);
  assert.match(SETTLEMENT_COPY_BANNER, /payment reference/i);
});

test("settlement method labels map counter tenders for the receipt", () => {
  assert.equal(settlementMethodLabel("cash"), "Cash");
  assert.equal(settlementMethodLabel("card"), "Card");
  assert.equal(settlementMethodLabel("sadad_app"), "Other");
  assert.equal(settlementMethodLabel("split"), "Split");
});

test("settlement print phases follow settlement claim columns", () => {
  assert.equal(settlementPhase({}), "unprinted");
  assert.equal(settlementPhase({ settlement_print_claim_id: "c1" }), "claimed");
  assert.equal(settlementPhase({ settlement_printed_at: "t" }), "printed");
});

test("settlement claim SQL requires paid and separate settlement columns", () => {
  assert.match(settlementClaimSetSql(), /settlement_print_claim_id/);
  assert.match(settlementConfirmSetSql(), /settlement_printed_at/);
  assert.doesNotMatch(settlementConfirmSetSql(), /\bprint_count\b/);
  assert.match(settlementAutoClaimPredicate(), /paid_at IS NOT NULL/);
  assert.match(settlementAutoClaimPredicate(), /settlement_printed_at IS NULL/);
  assert.match(
    settlementManualClaimPredicate(),
    /settlement_printed_at IS NULL/,
  );
  assert.match(
    settlementReprintClaimPredicate(),
    /settlement_printed_at IS NOT NULL/,
  );
});
