import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { menuSchema } from "../src/cms/schema";
import { defaultSelection, unitPrice } from "../src/ordering/price";
import { withOrderingMode } from "../src/branches/ordering-modes";
import { prepareTestDb } from "./helpers/test-db";

const nodeRequire = createRequire(import.meta.url);

describe("CMS orderingModes toggle", { concurrency: false }, () => {
  let dir: string;
  let dbUrl: string;
  let db: (typeof import("../src/cms/db"))["db"];
  let saveMenu: (typeof import("../src/cms/repository"))["saveMenu"];
  let readMenu: (typeof import("../src/cms/repository"))["readMenu"];
  let createStaffOrder: (typeof import("../src/ordering/staff-create"))["createStaffOrder"];
  let ordersRoute: typeof import("../src/app/api/orders/route");

  const baseMenu = menuSchema.parse(
    JSON.parse(readFileSync("data/initial-menu.json", "utf8")),
  );
  const openMenu = {
    ...baseMenu,
    branches: baseMenu.branches.map((branch) => ({
      ...branch,
      hours: branch.hours.map(() => ({ open: 0, close: 1440 })),
      orderingModes: ["pickup", "staff"] as ("pickup" | "staff")[],
    })),
  };
  const dish = openMenu.dishes.find(
    (d) =>
      d.channels.pickup.visible &&
      d.channels.pickup.available &&
      d.kind.type === "simple",
  )!;
  const selection = defaultSelection(dish);
  const expectedUnitMinor = Math.round(unitPrice(dish, selection) * 100);

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "sn-cms-toggle-"));
    dbUrl = `file:${dir}/orders.db`;
    process.env.CMS_DATABASE_URL = dbUrl;
    process.env.CMS_DATABASE_AUTH_TOKEN = "";
    process.env.VERCEL = "";
    process.env.VERCEL_ENV = "preview";
    process.env.PAYMENT_PROVIDER = "mock";
    delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;
    await prepareTestDb(dbUrl);

    const headers = nodeRequire("next/headers") as {
      cookies: unknown;
      headers: unknown;
    };
    const session =
      randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    headers.cookies = async () => ({
      get: (name: string) =>
        name === "sushinaa-order-session" ? { value: session } : undefined,
      set: () => {},
    });
    headers.headers = async () => new Headers({ host: "order.localhost" });

    ({ db } = await import("../src/cms/db"));
    ({ saveMenu, readMenu } = await import("../src/cms/repository"));
    ({ createStaffOrder } = await import("../src/ordering/staff-create"));
    ordersRoute = await import("../src/app/api/orders/route");

    await db.execute({
      sql: "INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)",
      args: [JSON.stringify(openMenu)],
    });
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function setModes(pickup: boolean, staff: boolean) {
    const current = await readMenu();
    const updated = {
      ...current.menu,
      branches: current.menu.branches.map((branch) => {
        if (branch.slug !== "down-town") return branch;
        let modes = withOrderingMode(branch.orderingModes, "pickup", pickup);
        modes = withOrderingMode(modes, "staff", staff);
        return { ...branch, orderingModes: modes };
      }),
    };
    await saveMenu(updated, current.revision, {
      actor: "test-admin",
      ip: null,
      userAgent: null,
    });
  }

  function postOrderRequest() {
    return ordersRoute.POST(
      new Request("http://order.localhost/api/orders", {
        method: "POST",
        headers: {
          origin: "http://order.localhost",
          host: "order.localhost",
          "content-type": "application/json",
          "idempotency-key": `idem-${randomUUID()}`,
        },
        body: JSON.stringify({
          branchId: "down-town",
          customer: {
            name: "Toggle Guest",
            phone: "55551234",
            brand: "toyota",
            plate: "Q123456",
            colour: "silver",
            car: "Camry",
            instructions: "",
          },
          lines: [
            {
              dishId: dish.id,
              selection,
              quantity: 1,
              note: "",
              expectedUnitMinor,
            },
          ],
        }),
      }),
    );
  }

  async function punchStaffOrder() {
    const current = await readMenu();
    return createStaffOrder(
      {
        branchId: "down-town",
        plate: "123456",
        phone: "",
        instructions: "",
        couponCode: "",
        idempotencyKey: `staff-${randomUUID()}`,
        lines: [
          {
            dishId: dish.id,
            selection,
            quantity: 1,
            note: "",
            expectedUnitMinor,
          },
        ],
      },
      current.menu,
      current.revision,
      { kind: "all" },
      { actor: "test-staff", ip: null, userAgent: null },
      "test-staff",
    );
  }

  test("pickup off returns 409 BRANCH_UNAVAILABLE on POST /api/orders while Sadad return page stays reachable", async () => {
    await setModes(false, true);
    const res = await postOrderRequest();
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { code: "BRANCH_UNAVAILABLE" });

    // /[branch]/order return route must NOT call notFound() when pickup is off.
    const pageProbe = spawnSync(
      process.execPath,
      [
        "--experimental-test-module-mocks",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        import { createRequire } from 'node:module';
        const req = createRequire(import.meta.url);
        req.extensions['.css'] = () => {};
        let notFoundCalled = false;
        mock.module('next/navigation', {
          namedExports: {
            notFound() { notFoundCalled = true; throw new Error('NEXT_NOT_FOUND'); },
          },
        });
        mock.module('next/headers', {
          namedExports: {
            headers: async () => new Headers({ host: 'order.localhost' }),
            cookies: async () => ({ get: () => undefined, set() {} }),
          },
        });
        const mod = await import('./src/app/[branch]/order/page.tsx');
        const Page = mod.default?.default ?? mod.default;
        const el = await Page({
          params: Promise.resolve({ branch: 'down-town' }),
          searchParams: Promise.resolve({ pay: 'received', order: 'SU-00000000-0000-4000-8000-000000000001' }),
        });
        assert.equal(notFoundCalled, false);
        assert.ok(el);
      `,
      ],
      {
        encoding: "utf8",
        cwd: process.cwd(),
        env: {
          ...process.env,
          VERCEL: "",
          CMS_DATABASE_URL: dbUrl,
          CMS_DATABASE_AUTH_TOKEN: "",
          PAYMENT_PROVIDER: "mock",
        },
      },
    );
    assert.equal(pageProbe.status, 0, pageProbe.stderr || pageProbe.stdout);
  });

  test("staff off refuses staff create, and toggling both on restores both", async () => {
    await setModes(true, false);
    await assert.rejects(punchStaffOrder(), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "BRANCH_UNAVAILABLE");
      return true;
    });

    await setModes(true, true);
    const createdPickup = await postOrderRequest();
    assert.equal(createdPickup.status, 201);
    const createdStaff = await punchStaffOrder();
    assert.ok(createdStaff.id.startsWith("SU-"));
  });
});
