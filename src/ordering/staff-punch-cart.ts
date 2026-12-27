import type { Dish, Selection } from "@/catalog/types";

export type StoredPunchLine = {
  key: string;
  dishId: string;
  selection: Selection;
  quantity: number;
  note: string;
  unitMinor: number;
};

export type StoredPunchAttempt = { body: string; key: string };

export type StoredPunchCart = {
  lines: StoredPunchLine[];
  plate: string;
  phone: string;
  couponCode: string;
  attempt: StoredPunchAttempt | null;
};

export type PunchStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function staffPunchCartKey(branchId: string): string {
  return `sushinaa-staff-punch:${branchId}`;
}

const emptyCart = (): StoredPunchCart => ({
  lines: [],
  plate: "",
  phone: "",
  couponCode: "",
  attempt: null,
});

export function readStaffPunchCart(
  branchId: string,
  storage: PunchStorage,
): StoredPunchCart {
  if (!branchId) return emptyCart();
  try {
    const raw = storage.getItem(staffPunchCartKey(branchId));
    if (!raw) return emptyCart();
    const parsed = JSON.parse(raw) as Partial<StoredPunchCart>;
    const lines = Array.isArray(parsed.lines)
      ? parsed.lines.filter((line): line is StoredPunchLine =>
          Boolean(
            line &&
            typeof line.key === "string" &&
            typeof line.dishId === "string" &&
            Number.isSafeInteger(line.quantity) &&
            line.quantity > 0,
          ),
        )
      : [];
    const attempt =
      parsed.attempt &&
      typeof parsed.attempt.key === "string" &&
      typeof parsed.attempt.body === "string"
        ? { key: parsed.attempt.key, body: parsed.attempt.body }
        : null;
    return {
      lines,
      plate: typeof parsed.plate === "string" ? parsed.plate : "",
      phone: typeof parsed.phone === "string" ? parsed.phone : "",
      couponCode:
        typeof parsed.couponCode === "string" ? parsed.couponCode : "",
      attempt,
    };
  } catch {
    return emptyCart();
  }
}

export function writeStaffPunchCart(
  branchId: string,
  cart: StoredPunchCart,
  storage: PunchStorage,
): void {
  if (!branchId) return;
  if (
    !cart.lines.length &&
    !cart.attempt &&
    !cart.plate &&
    !cart.phone &&
    !cart.couponCode
  ) {
    storage.removeItem(staffPunchCartKey(branchId));
    return;
  }
  storage.setItem(staffPunchCartKey(branchId), JSON.stringify(cart));
}

export function clearStaffPunchCart(
  branchId: string,
  storage: PunchStorage,
): void {
  if (!branchId) return;
  storage.removeItem(staffPunchCartKey(branchId));
}

export function rehydratePunchLines(
  lines: readonly StoredPunchLine[],
  dishes: readonly Dish[],
): Array<StoredPunchLine & { dish: Dish }> {
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  return lines.flatMap((line) => {
    const dish = byId.get(line.dishId);
    return dish ? [{ ...line, dish }] : [];
  });
}
