/** Operations views whose data is filtered by the shared top-bar branch. */
export const BRANCH_SCOPED_SECTIONS = [
  "Dashboard",
  "NewOrder",
  "Orders",
  "History",
  "Voided",
  "Shifts",
  "Payments",
] as const;

const BRANCH_SCOPED = new Set<string>(BRANCH_SCOPED_SECTIONS);

export function isBranchScopedSection(section: string): boolean {
  return BRANCH_SCOPED.has(section);
}

/** Shifts always run on one concrete branch, so the header omits All branches. */
export function headerAllowsAllBranches(section: string): boolean {
  return section !== "Shifts";
}

/** Pick a real branch slug when the shared filter is empty or unknown. */
export function concreteOpsBranch(
  branch: string,
  slugs: readonly string[],
  fallback = "",
): string {
  if (slugs.includes(branch)) return branch;
  if (fallback && slugs.includes(fallback)) return fallback;
  return slugs[0] ?? "";
}
