import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { harness } from "./harness.mjs";
import { parseCsv } from "./report-downloads.mjs";
const exec = promisify(execFile);
async function checkout(root) {
  await mkdir(root);
  for (const name of [
    "package.json",
    "pnpm-lock.yaml",
    "OPERATIONS.json",
    "RUN-LOCALLY.md",
    "ACCEPTANCE.md",
    "SEED-COMMAND-CONTRACT.md",
    "OPERATIONS.md",
    ".node-version",
    "wrangler.jsonc",
    "deploy.json",
    "rer-setup.json",
    "scripts",
    "src",
    "migrations",
  ])
    await cp(name, join(root, name), { recursive: true });
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
}
async function archive(root, args) {
  const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" };
  delete env.RER_LOCAL_OPERATION;
  delete env.RER_LOCAL_STATE_PATH;
  await exec(
    process.execPath,
    [
      resolve("node_modules/@runeditrun/rer/global/rer.mjs"),
      ...args,
      "--no-queue",
    ],
    { cwd: root, env, maxBuffer: 2e6 },
  );
}
test(
  "Native restore retains stock, sale receipts, drawer counts and once-only request identities",
  { timeout: 240000 },
  async () => {
    const temp = await mkdtemp(join(tmpdir(), "strap-retail-restore-")),
      source = join(temp, "source"),
      restored = join(temp, "restored"),
      file = join(temp, "retail.rer");
    let h;
    try {
      await checkout(source);
      await checkout(restored);
      await exec(
        process.execPath,
        [
          resolve("node_modules/wrangler/bin/wrangler.js"),
          "d1",
          "migrations",
          "apply",
          "foundation",
          "--local",
        ],
        {
          cwd: source,
          env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
          maxBuffer: 2e6,
        },
      );
      h = await harness({ root: source });
      await h.confirmSetup(h.owner);
      await h.cmd("studio.save", {
        location: "Brooklyn",
        timeZone: "America/New_York",
      });
      const member = await h.person("Shopper"),
        supplier = await h.cmd("retail.supplier.add", {
          name: "Apparel",
          reference: "synthetic-strap-101",
          requestId: "supplier",
        }),
        sku = await h.cmd("retail.sku.add", {
          name: "Shirt",
          sku: "S",
          barcode: "synthetic-strap-101",
          variant: "Small",
          supplierId: supplier.id,
          priceCents: 2000,
          lowStock: 1,
          requestId: "sku",
        });
      await h.cmd("retail.receive", {
        skuId: sku.id,
        quantity: 3,
        reference: "synthetic-strap-107",
        requestId: "receive",
      });
      const drawer = await h.cmd("drawer.open", {
          register: "Desk",
          floatCents: 15000,
          requestId: "open",
        }),
        input = {
          skuId: sku.id,
          personId: member.id,
          quantity: 1,
          expectedCents: 2000,
          tender: "cash",
          sessionId: drawer.id,
          reference: "synthetic-strap-103",
          requestId: "sale",
        };
      const sale = await h.cmd("retail.sell", input);
      await h.cmd("drawer.close", {
        sessionId: drawer.id,
        denominations: [{ cents: 1000, count: 17 }],
        requestId: "close",
      });
      const commissionRule = await h.cmd("pay.commission.rule.save", {
        skuId: sku.id, mode: "percentage", basisPoints: 1250,
        effectiveAt: new Date(Date.now() + 3000).toISOString(),
      });
      const gift = await h.cmd("retail.gift.issue", {
        personId: member.id,
        recipientId: member.id,
        amountCents: 10000,
        tender: "external",
        reference: "synthetic-strap-104",
        requestId: "gift",
      });
      await h.cmd("retail.promotion.add", {
        code: "ARCHIVE",
        amountCents: 500,
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 86400000).toISOString(),
        maxUses: 1,
        perMember: 1,
        stackable: false,
        requestId: "promo",
      });
      const deskPerson=await h.person("ArchiveDesk"), manager=await h.person("ArchiveManager");
      const retailGrant={personId:deskPerson.id,enabled:true,sale:true,refund:false,memberIds:[member.id],locationIds:["studio"]};
      await h.cmd("retail.staff.grant",retailGrant);
      const desk=await h.signIn(deskPerson.email);
      await h.enroll(desk);
      await h.cmd("manager.grant",{id:manager.id,locationIds:["studio"]});
      await h.cmd("clock.approver.grant",{personId:manager.id,enabled:true});
      const managerCookie=await h.signIn(manager.email);
      await h.enroll(managerCookie);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(commissionRule.effectiveAt) - Date.now() + 25)));
      const giftInput = {
          skuId: sku.id,
          personId: member.id,
          quantity: 1,
          expectedCents: 1500,
          tender: "gift",
          giftCardId: gift.id,
          promoCodes: ["ARCHIVE"],
          reference: "synthetic-strap-106",
          requestId: "gift-sale",
        },
        giftSale = await h.cmd("retail.sell", giftInput, desk);
      const coach = await h.person("ClockStaff", "instructor");
      const minute = 60_000;
      const start = new Date(Math.ceil((Date.now() + 24 * 60 * minute) / minute) * minute);
      const date = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(start));
      date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
      const draft = await h.cmd("classes.prepare", {
        week: date.toISOString().slice(0, 10),
        classes: [{
          title: "Archive Mat", room: "Mat", instructorId: coach.id, capacity: 1,
          start: start.toISOString(), end: new Date(+start + 45 * minute).toISOString(),
        }],
      });
      const [entry] = (await h.cmd("classes.publish", { id: draft.id })).classes;
      const cart = {
        classId: entry.id, personId: member.id, dropInCents: 2500,
        items: [{ skuId: sku.id, quantity: 1 }], expectedCents: 4500,
        tender: "external", reference: "synthetic-strap-cart-archive", requestId: "archive-cart",
      };
      const cartReceipt = await h.cmd("retail.cart.checkout", cart);
      const shift = await h.cmd(
          "clock.in",
          {
            job: "Archive desk",
            requestId: "clock-in",
          },
          coach.cookie,
        ),
        endAt = new Date(Date.now() - 60000).toISOString();
      await h.cmd(
        "clock.correction.request",
        {
          shiftId: shift.id,
          revision: 0,
          startAt: new Date(Date.parse(endAt) - 3600000).toISOString(),
          endAt,
          breakMinutes: 0,
          reason: "Missed clock-out",
          requestId: "clock-correction",
        },
        coach.cookie,
      );
      const approvalInput = {
          shiftId: shift.id,
          revision: 1,
          requestId: "clock-approve",
        },
        approval = await h.cmd("clock.approve", approvalInput, managerCookie);
      const beforeClock = (
        await h.send("/api/strap/time-clock", undefined, h.owner)
      ).value;
      const earnings = async (cookie) => {
        const response = await h.send("/api/strap/teaching-pay", undefined, cookie);
        assert.equal(response.status, 200, response.text);
        return response.value.commissions;
      };
      const beforeCommissions = await earnings(desk);
      assert.deepEqual(beforeCommissions.map(row => [row.commissionRuleId, row.retailSaleId, row.staffId, row.amountCents]),
        [[commissionRule.id, giftSale.id, deskPerson.id, 188]]);
      const commissionRecords = async (cookie) => {
        const response = await h.send("/api/strap/exit.json", undefined, cookie);
        assert.equal(response.status, 200, response.text);
        const { tables, csv, manifest } = response.value;
        const isCommission = row => ["retailCommissionRule", "retailCommission"].includes(row.kind);
        const records = tables.st_records.filter(isCommission);
        const [columns, ...cells] = parseCsv(csv["st_records.csv"]);
        assert.deepEqual(cells.map(values => Object.fromEntries(columns.map((key, i) => [key, values[i]]))).filter(isCommission), records);
        for (const [field, table] of [["skuId", "st_records"], ["commissionRuleId", "st_records"], ["retailSaleId", "st_records"], ["retailReturnId", "st_records"], ["staffId", "st_people"]]) {
          assert.ok(manifest.relationships.some(link => link.from === `st_records.data.${field}` && link.to === `${table}.id`));
        }
        return records;
      };
      const beforeCommissionRecords = await commissionRecords(h.owner);
      const byId = new Map(beforeCommissionRecords.map(row => [row.id, JSON.parse(row.data)]));
      const cartSaleId = cartReceipt.cartLines.find(line => line.skuId === sku.id).retailSaleId;
      const cartCommission = [...byId.values()].find(row => row.retailSaleId === cartSaleId);
      assert.equal(byId.size, 3);
      assert.deepEqual(
        [cartCommission.commissionRuleId, cartCommission.staffId, cartCommission.actorId, cartCommission.amountCents],
        [commissionRule.id, null, cartReceipt.recordedBy, 250],
      );
      assert.deepEqual(byId.get(commissionRule.id), commissionRule);
      assert.deepEqual(byId.get(beforeCommissions[0].id), beforeCommissions[0]);
      const before = (await h.send("/api/strap/retail", undefined, h.owner))
          .value,
        auth = h.auth;
      const cartRecordIds = [cartReceipt.id, ...cartReceipt.cartLines.flatMap(line =>
        [line.bookingId,line.classId,line.packId,line.chargeId,line.retailSaleId,line.skuId].filter(Boolean))];
      const cartExit = async cookie => {
        const exit = await h.send("/api/strap/exit.json", undefined, cookie);
        assert.equal(exit.status,200);
        const related = exit.value.tables.st_records.filter(row => cartRecordIds.includes(row.id));
        assert.equal(related.length,cartRecordIds.length);
        assert.deepEqual(JSON.parse(related.find(row => row.id === cartReceipt.id).data).cartLines,cartReceipt.cartLines);
        return related;
      };
      const beforeCartExit = await cartExit(h.owner);
      await h.close();
      h = null;
      await archive(source, ["export", "--output", file]);
      await archive(restored, ["import", "--input", file, "--yes"]);
      h = await harness({ root: restored, auth, owner: "old-session=invalid" });
      const owner = await h.signIn(auth.OWNER_EMAIL);
      await h.confirmSetup(owner);
      await h.enroll(owner);
      assert.deepEqual(await commissionRecords(owner), beforeCommissionRecords);
      const after = (await h.send("/api/strap/retail", undefined, owner)).value;
      assert.deepEqual(after, before);
      assert.deepEqual(await cartExit(owner), beforeCartExit);
      assert.deepEqual(await h.cmd("retail.sell", input, owner), sale);
      assert.deepEqual(await h.cmd("retail.cart.checkout", cart, owner), cartReceipt);
      assert.equal((await h.state(owner)).bookings.filter(b => b.classId === entry.id).length, 1);
      const receiptPage = await h.send("/app/retail?receipt=" + cartReceipt.id, undefined, owner);
      assert.match(receiptPage.text, /Drop-in · Archive Mat[\s\S]*Shirt · Small[\s\S]*\$45\.00/);
      const replay = (await h.send("/api/strap/retail", undefined, owner))
        .value;
      assert.equal(replay.sales.length, 3);
      assert.equal(replay.cartReceipts.length, 1);
      assert.equal(replay.movements.length, 4);
      assert.equal(replay.sessions[0].expectedCents, 17000);
      assert.equal(replay.sessions[0].countedCents, 17000);
      assert.equal(replay.gifts.liabilityCents, 8500);
      const restoredDesk=await h.reinvite(deskPerson,owner);
      assert.equal((await h.send("/api/strap/retail",undefined,restoredDesk)).status,403);
      await h.enroll(restoredDesk);
      assert.deepEqual(await h.cmd("retail.sell", giftInput, restoredDesk), giftSale);
      assert.deepEqual(await earnings(restoredDesk), beforeCommissions);
      const restoredManager=await h.reinvite(manager,owner);
      await h.enroll(restoredManager);
      assert.deepEqual(
        await h.cmd("clock.approve", approvalInput, restoredManager),
        approval,
      );
      const afterClock = (
        await h.send("/api/strap/time-clock", undefined, owner)
      ).value;
      assert.deepEqual(afterClock, beforeClock);
      assert.ok(
        (
          await h.send("/api/strap/time-clock.csv", undefined, owner)
        ).text.includes(shift.id),
      );
      const returnInput = {
        saleId: giftSale.id, quantity: 1, restock: true, reason: "Returned after restore", requestId: "restored-return",
      };
      const returned = await h.cmd("retail.return", returnInput, owner);
      assert.deepEqual(await h.cmd("retail.return", returnInput, owner), returned);
      assert.deepEqual((await earnings(restoredDesk)).map(row => [row.retailReturnId, row.amountCents]),
        [[null, 188], [returned.id, -188]]);
    } finally {
      if (h) await h.close();
      await rm(temp, { recursive: true, force: true });
    }
  },
);
