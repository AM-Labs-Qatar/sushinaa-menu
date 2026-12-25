import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH_SCOPED_SECTIONS,
  concreteOpsBranch,
  headerAllowsAllBranches,
  isBranchScopedSection,
} from "../src/components/admin/ops-branch";

const GLOBAL_SECTIONS = [
  "Menu",
  "Categories",
  "Coupons",
  "Branches",
  "Users",
  "SupervisorPin",
  "Settings",
  "Activity",
] as const;

test("top-bar branch selector is scoped to operations views", () => {
  for (const section of BRANCH_SCOPED_SECTIONS) {
    assert.equal(isBranchScopedSection(section), true, section);
  }
  for (const section of GLOBAL_SECTIONS) {
    assert.equal(isBranchScopedSection(section), false, section);
  }
});

test("Shifts omits All branches while other scoped views keep it", () => {
  assert.equal(headerAllowsAllBranches("Shifts"), false);
  for (const section of BRANCH_SCOPED_SECTIONS) {
    if (section === "Shifts") continue;
    assert.equal(headerAllowsAllBranches(section), true, section);
  }
});

test("concreteOpsBranch keeps a known slug and otherwise falls back", () => {
  const slugs = ["down-town", "west-bay"];
  assert.equal(concreteOpsBranch("west-bay", slugs), "west-bay");
  assert.equal(concreteOpsBranch("", slugs), "down-town");
  assert.equal(concreteOpsBranch("missing", slugs, "west-bay"), "west-bay");
  assert.equal(concreteOpsBranch("", slugs, "missing"), "down-town");
  assert.equal(concreteOpsBranch("", []), "");
});
