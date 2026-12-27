import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";

const nodeRequire = createRequire(import.meta.url);
const ADMIN_TOKEN = "editpin-admin-token";
const STAFF_TOKEN = "editpin-staff-token";

let db: (typeof import("../src/cms/db"))["db"];
let createRoute: typeof import("../src/app/api/admin/orders/route");
let editsRoute: typeof import("../src/app/api/admin/orders/[id]/edits/route");
let approval: typeof import("../src/ordering/supervisor-approval");
let dir: string;

const baseMenu = menuSchema.parse(
  JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
);
const menu = {
  ...baseMenu,
  branches: baseMenu.branches.map((branch) =>
    branch.slug === "down-town"
      ? {
          ...branch,
          orderingModes: withOrderingMode(
            branch.orderingModes ?? ["pickup"],
            "staff",
            true,
          ),
        }
      : branch,
  ),
};
const dish = menu.dishes.find(
  (d) =>
    d.channels.pickup.visible &&
    d.channels.pickup.available &&
    d.kind.type === "simple" &&
    unitPrice(d, defaultSelection(d)) > 0,
);
if (!dish) throw new Error("fixture menu has no priced simple dish");
const selection = defaultSelection(dish);
const unit = Math.round(unitPrice(dish, selection) * 100);
if (unit <= 1) throw new Error("fixture dish price too small for a split");

function installStaffCookie(token: string) {
  const headers = nodeRequire("next/headers") as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) =>
      name === "sushinaa-admin" ? { value: token } : undefined,
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "http://localhost",
      host: "localhost",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sn-editpin-"));
  process.env.CMS_DATABASE_URL = `file:${join(dir, "test.db")}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "preview";
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);
  const repository = await import("../src/ordering/checkout/repository");
  await repository.initOrders();
  ({ db } = await import("../src/cms/db"));
  const stored = {
    ...menu,
    branches: menu.branches.map((branch) => ({
      ...branch,
      hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
    })),
  };
  await db.execute({
    sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
    args: [JSON.stringify(stored)],
  });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ["US-editpin-admin", "editpin-admin", ADMIN_TOKEN, "admin", null],
    [
      "US-editpin-staff",
      "editpin-staff",
      STAFF_TOKEN,
      "branch_staff",
      "down-town",
    ],
  ] as const) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,?,?,1,NULL,?,?)`,
      args: [userId, username, "x", role, branchId, now, now],
    });
    await db.execute({
      sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
      args: [
        createHash("sha256").update(token).digest("hex"),
        userId,
        1,
        Date.now() + 3_600_000,
        now,
      ],
    });
  }
  createRoute = await import("../src/app/api/admin/orders/route");
  editsRoute = await import("../src/app/api/admin/orders/[id]/edits/route");
  approval = await import("../src/ordering/supervisor-approval");
  await approval.setSupervisorPin("down-town", "1234", {
    actor: "editpin-admin",
    ip: null,
    userAgent: null,
  });
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function place(plate: string) {
  installStaffCookie(ADMIN_TOKEN);
  const response = await createRoute.POST(
    post("http://localhost/api/admin/orders", {
      branchId: "down-town",
      plate,
      instructions: "",
      idempotencyKey: randomUUID().replace(/-/g, ""),
      lines: [
        {
          dishId: dish!.id,
          selection,
          quantity: 1,
          note: "",
          expectedUnitMinor: unit,
        },
      ],
    }),
  );
  const body = (await response.json()) as {
    id?: string;
    totalMinor?: number;
    code?: string;
  };
  assert.equal(response.status, 201, JSON.stringify(body));
  return { id: body.id!, totalMinor: unit };
}

async function setStatus(id: string, status: string) {
  await db.execute({
    sql: "UPDATE orders SET status=? WHERE id=?",
    args: [status, id],
  });
}

function edit(id: string, body: unknown) {
  return editsRoute.POST(
    post(`http://localhost/api/admin/orders/${id}/edits`, body),
    { params: Promise.resolve({ id }) },
  );
}

async function tokenFor(
  action: "discount" | "cancel" | "edit_order",
  orderId?: string,
) {
  const { token } = await approval.verifySupervisorPin({
    branchId: "down-town",
    pin: "1234",
    action,
    orderId,
    ctx: { actor: "editpin-staff", ip: "127.0.0.1", userAgent: "test" },
    ip: "127.0.0.1",
  });
  return token;
}

async function totalMinor(id: string) {
  const row = (
    await db.execute({
      sql: "SELECT total_minor FROM orders WHERE id=?",
      args: [id],
    })
  ).rows[0];
  return Number(row.total_minor);
}

test("staff discount needs a supervisor approval; admin does not", async () => {
  const placed = await place("PIN1");
  await setStatus(placed.id, "placed");
  const body = {
    kind: "order_discount",
    mode: "percent",
    bp: 1000,
    reasonCode: "goodwill",
  };

  installStaffCookie(STAFF_TOKEN);
  const denied = await edit(placed.id, body);
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );
  assert.equal(await totalMinor(placed.id), unit);

  const wrongAction = await tokenFor("cancel", placed.id);
  const wrong = await edit(placed.id, { ...body, approvalToken: wrongAction });
  assert.equal(wrong.status, 403);
  assert.equal(
    ((await wrong.json()) as { code: string }).code,
    "APPROVAL_INVALID",
  );

  const token = await tokenFor("discount", placed.id);
  const ok = await edit(placed.id, { ...body, approvalToken: token });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(
    await totalMinor(placed.id),
    unit - Math.floor((unit * 1000 + 5000) / 10000),
  );

  installStaffCookie(ADMIN_TOKEN);
  const adminOk = await edit(placed.id, {
    kind: "order_discount",
    mode: "amount",
    amountMinor: 100,
    reasonCode: "loyalty",
  });
  assert.equal(adminOk.status, 200, JSON.stringify(await adminOk.json()));
});

test("staff line discount needs approval too", async () => {
  const placed = await place("PIN2");
  await setStatus(placed.id, "placed");
  installStaffCookie(STAFF_TOKEN);
  const denied = await edit(placed.id, {
    kind: "line_discount",
    lineId: "L0",
    mode: "amount",
    amountMinor: 100,
    reasonCode: "goodwill",
  });
  assert.equal(denied.status, 403);
  const token = await tokenFor("discount", placed.id);
  const ok = await edit(placed.id, {
    kind: "line_discount",
    lineId: "L0",
    mode: "amount",
    amountMinor: 100,
    reasonCode: "goodwill",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(await totalMinor(placed.id), unit - 100);
});

test("staff edits need no approval before acceptance; after acceptance only removals and reductions need a PIN", async () => {
  const placed = await place("PIN3");
  await setStatus(placed.id, "placed");
  installStaffCookie(STAFF_TOKEN);
  const free = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 2,
    reasonCode: "customer_request",
  });
  assert.equal(free.status, 200, JSON.stringify(await free.json()));

  await setStatus(placed.id, "preparing");
  // Additive changes stay PIN-free after the kitchen accepts the ticket.
  const raise = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 3,
    reasonCode: "customer_request",
  });
  assert.equal(raise.status, 200, JSON.stringify(await raise.json()));
  const add = await edit(placed.id, {
    kind: "add_item",
    dishId: dish!.id,
    selection,
    quantity: 1,
    reasonCode: "customer_request",
  });
  assert.equal(add.status, 200, JSON.stringify(await add.json()));

  // Reducing qty or voiding still needs edit_order approval.
  const denied = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 1,
    reasonCode: "customer_request",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );
  const token = await tokenFor("edit_order", placed.id);
  const ok = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 1,
    reasonCode: "customer_request",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));

  // Paid orders still gate discounts; additive qty is blocked as an increase,
  // and reductive edits still need a PIN.
  const paid = await place("PIN4");
  await setStatus(paid.id, "paid");
  await db.execute({
    sql: "UPDATE orders SET paid_at=? WHERE id=?",
    args: [new Date().toISOString(), paid.id],
  });
  installStaffCookie(STAFF_TOKEN);
  const paidReduceDenied = await edit(paid.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 1,
    reasonCode: "customer_request",
  });
  assert.equal(paidReduceDenied.status, 403);
  const paidToken = await tokenFor("discount", paid.id);
  const paidDecrease = await edit(paid.id, {
    kind: "line_discount",
    lineId: "L0",
    mode: "amount",
    amountMinor: 100,
    reasonCode: "goodwill",
    approvalToken: paidToken,
  });
  assert.equal(
    paidDecrease.status,
    200,
    JSON.stringify(await paidDecrease.json()),
  );
  const adjustment = (
    await db.execute({
      sql: "SELECT amount_minor FROM order_adjustments WHERE order_id=?",
      args: [paid.id],
    })
  ).rows;
  assert.equal(adjustment.length, 1);
  assert.equal(Number(adjustment[0].amount_minor), 100);
});

test("staff cannot raise qty on a complimentary line without edit_order approval", async () => {
  const placed = await place("PIN6");
  await setStatus(placed.id, "preparing");
  installStaffCookie(ADMIN_TOKEN);
  const complimented = await edit(placed.id, {
    kind: "compliment",
    lineId: "L0",
    reasonCode: "goodwill",
  });
  assert.equal(
    complimented.status,
    200,
    JSON.stringify(await complimented.json()),
  );

  installStaffCookie(STAFF_TOKEN);
  const denied = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 3,
    reasonCode: "customer_request",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const token = await tokenFor("edit_order", placed.id);
  const ok = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 3,
    reasonCode: "customer_request",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(await totalMinor(placed.id), 0);
});

test("staff cannot raise qty on a fully percentage-discounted line without edit_order approval", async () => {
  const placed = await place("PIN7");
  await setStatus(placed.id, "preparing");
  installStaffCookie(STAFF_TOKEN);
  const discountToken = await tokenFor("discount", placed.id);
  const discounted = await edit(placed.id, {
    kind: "line_discount",
    lineId: "L0",
    mode: "percent",
    bp: 10_000,
    reasonCode: "goodwill",
    approvalToken: discountToken,
  });
  assert.equal(discounted.status, 200, JSON.stringify(await discounted.json()));
  assert.equal(await totalMinor(placed.id), 0);

  const denied = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 5,
    reasonCode: "customer_request",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const token = await tokenFor("edit_order", placed.id);
  const ok = await edit(placed.id, {
    kind: "qty",
    lineId: "L0",
    quantity: 5,
    reasonCode: "customer_request",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(await totalMinor(placed.id), 0);
});

test("staff cannot add items under a 100% order discount without edit_order approval", async () => {
  const placed = await place("PIN8");
  await setStatus(placed.id, "preparing");
  installStaffCookie(STAFF_TOKEN);
  const discountToken = await tokenFor("discount", placed.id);
  const waived = await edit(placed.id, {
    kind: "order_discount",
    mode: "percent",
    bp: 10_000,
    reasonCode: "goodwill",
    approvalToken: discountToken,
  });
  assert.equal(waived.status, 200, JSON.stringify(await waived.json()));
  assert.equal(await totalMinor(placed.id), 0);

  const denied = await edit(placed.id, {
    kind: "add_item",
    dishId: dish!.id,
    selection,
    quantity: 1,
    reasonCode: "customer_request",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const token = await tokenFor("edit_order", placed.id);
  const ok = await edit(placed.id, {
    kind: "add_item",
    dishId: dish!.id,
    selection,
    quantity: 1,
    reasonCode: "customer_request",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(await totalMinor(placed.id), 0);
});

test("voiding the last line of an approved order cancels it under the same approval", async () => {
  // A punched order starts in 'preparing', so the void needs an edit_order
  // approval. The cancellation is a consequence of that approved edit, not
  // a second staff cancel, so it must not ask for another approval.
  const placed = await place("PIN5");
  installStaffCookie(STAFF_TOKEN);
  const denied = await edit(placed.id, {
    kind: "void",
    lineId: "L0",
    reasonCode: "customer_request",
  });
  assert.equal(denied.status, 403);
  assert.equal(
    ((await denied.json()) as { code: string }).code,
    "APPROVAL_REQUIRED",
  );

  const token = await tokenFor("edit_order", placed.id);
  const ok = await edit(placed.id, {
    kind: "void",
    lineId: "L0",
    reasonCode: "customer_request",
    approvalToken: token,
  });
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  const row = (
    await db.execute({
      sql: "SELECT status FROM orders WHERE id=?",
      args: [placed.id],
    })
  ).rows[0];
  assert.equal(String(row.status), "cancelled");
});
