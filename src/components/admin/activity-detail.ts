import { formatOrderNumber } from "@/ordering/order-number";

export type ActivityRow = {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  label: string | null;
  diff: Record<string, unknown> | null;
  ip: string | null;
  userAgent: string | null;
  orderNumber?: number | null;
  paymentReference?: string | null;
};

const FIELDS: Record<string, string> = {
  phone: "phone number",
  hours: "opening hours",
  name: "name",
  nameAr: "Arabic name",
  description: "description",
  descriptionAr: "Arabic description",
  section: "category",
  image: "card photo",
  optionsImage: "options photo",
  imageFocus: "focal point",
  imageAlt: "photo description",
  imageAltAr: "Arabic photo description",
  kind: "price and options",
  extras: "extras",
  freeDips: "free dips",
  piecesNote: "pieces note",
  order: "position",
  visible: "visibility",
  available: "availability",
  featured: "featured",
  tags: "tags",
  logo: "menu logo",
  documentLogo: "document logo",
  whatsappE164: "WhatsApp number",
};

export const field = (key: string) =>
  FIELDS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

const show = (v: unknown) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (s === undefined || s === "null" || s === "") return "—";
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
};

export function changes(row: ActivityRow) {
  if (
    !row.diff ||
    row.action === "media.upload" ||
    "after" in row.diff ||
    "before" in row.diff
  )
    return [];
  // Diff values are normally { from, to } objects, but some writers store
  // plain values too — e.g. an order.edited row written without a note had
  // `note: null`. Reading `.from` on those threw during render and took down
  // the whole Activity tab, so only object values are rendered.
  return Object.entries(row.diff).filter(
    ([, change]) => typeof change === "object" && change !== null,
  ) as [string, { from: unknown; to: unknown }][];
}

export function detailLine(row: ActivityRow) {
  const bits: string[] = [];
  if (row.action !== "session.sign_in_failed" && row.actor)
    bits.push(row.actor);
  if (row.orderNumber != null)
    bits.push(`#${formatOrderNumber(row.orderNumber)}`);
  if (row.paymentReference) bits.push(row.paymentReference);
  for (const [key, change] of changes(row))
    bits.push(`${field(key)}: ${show(change.from)}→${show(change.to)}`);
  if (row.ip) bits.push(row.ip);
  return bits.join(" · ");
}
