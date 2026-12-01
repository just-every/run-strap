import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import { run } from "./harness.mjs";
import { fixedClock } from "./fixed-clock.mjs";
import { totp } from "./mfa-helpers.mjs";
import { parseCsv, readDownload } from "./report-downloads.mjs";

const init = async (h) => {
  await h.confirmSetup(h.owner);
  await h.cmd("studio.save", {
    location: "Brooklyn",
    timeZone: "America/New_York",
  });
  const member = await h.person("Shopper");
  const supplier = await h.cmd("retail.supplier.add", {
    name: "Studio Apparel",
    reference: "synthetic-strap-1",
    requestId: "supplier",
  });
  return { member, supplier };
};
const variant = (supplier, size, priceCents = 2000) => ({
  supplierId: supplier.id,
  sku: "SHIRT-" + size,
  barcode: "synthetic-strap-" + [...size].map((c) => c.charCodeAt(0)).join(""),
  name: "Studio shirt",
  variant: size,
  priceCents,
  lowStock: 1,
  requestId: "sku-" + size,
});
const receive = (sku, quantity, requestId, locationId = "studio") => ({
  skuId: sku.id,
  quantity,
  reference:
    "synthetic-strap-" + [...requestId].map((c) => c.charCodeAt(0)).join(""),
  requestId,
  locationId,
});
const sell = (member, sku, requestId, extra = {}) => ({
  personId: member.id,
  skuId: sku.id,
  locationId: "studio",
  quantity: 1,
  expectedCents: sku.priceCents,
  tender: "external",
  reference:
    "synthetic-strap-" + [...requestId].map((c) => c.charCodeAt(0)).join(""),
  requestId,
  ...extra,
});
const retail = async (h) =>
  (await h.send("/api/strap/retail", undefined, h.owner)).value;
const denied = async (h, name, input, cookie) => {
  const version = (await h.state()).version;
  assert.equal(
    (await h.send("/api/strap/command", { name, input }, cookie)).status,
    403,
  );
  assert.equal((await h.state()).version, version);
};

test("STAFF-005: retail earnings follow the seller and reverse once in the return period",
  { timeout: 120000 }, (t) => fixedClock(t, import.meta.url, "2031-01-01T12:00:00Z", () => run(async (h) => {
    const { member, supplier } = await init(h);
    const desk = await h.person("CommissionSeller"), manager = await h.person("CommissionManager");
    const scope = { enabled: true, scopes: [{ memberIds: [member.id], locationIds: ["studio"], doors: ["all"] }] };
    await h.cmd("staff.access.grant", { personId: desk.id, role: "front-desk", enabled: true, rights: { sale: scope } });
    await h.cmd("staff.access.grant", { personId: manager.id, role: "manager", enabled: true, rights: { sale: scope, refund: scope } });
    const deskFactor = await h.enroll(desk.cookie), managerFactor = await h.enroll(manager.cookie);
    const sku = await h.cmd("retail.sku.add", variant(supplier, "Commission"));
    await h.cmd("retail.receive", receive(sku, 12, "commission-stock"));

    const name = "pay.commission.rule.save";
    const percentage = { skuId: sku.id, mode: "percentage", basisPoints: 1667, effectiveAt: "2031-01-02T00:00:00Z" };
    const path = "/api/strap/teaching-pay";
    await denied(h, name, percentage, desk.cookie);
    await denied(h, name, percentage, member.cookie);
    await h.cmd(name, { ...percentage, basisPoints: 10001 }, h.owner, 400);
    const rule = await h.cmd(name, percentage);
    await h.cmd(name, percentage, h.owner, 409);
    const form = new URLSearchParams({ skuId: sku.id, mode: "flat", effectiveAt: "2031-02-01T00:00:00", rate: "2.51" });
    const posted = await h.mf.dispatchFetch(h.origin + "/app/action?name=" + name + "&returnTo=%2Fapp%2Fteaching-pay", {
      method: "POST", headers: { origin: h.origin, cookie: h.owner, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(), redirect: "manual",
    });
    assert.equal(posted.status, 303);
    const ownerPage = await h.send("/app/teaching-pay", undefined, h.owner);
    assert.equal(ownerPage.status, 200);
    assert.match(ownerPage.text, /Publish commission rule/);
    assert.match(ownerPage.text, /\$2\.51 per unit/);
    await h.cmd("retail.promotion.add", {
      skuId: sku.id, code: "STAFFTEST", amountCents: 2000, startsAt: percentage.effectiveAt, endsAt: "2031-02-01T00:00:00Z",
      maxUses: 1, perMember: 1, stackable: false, requestId: "commission-discount",
    });

    const report = async (query = "", cookie = h.owner) => {
      const result = await h.send(path + "?" + query, undefined, cookie);
      assert.equal(result.status, 200, result.text);
      return result.value;
    };
    const beforeRule = await h.cmd("retail.sell", sell(member, sku, "commission-before"), desk.cookie);
    assert.deepEqual((await report()).commissions, []);
    const clock = process.env.STRAP_RECOVERY_CLOCK;
    let offset = Number(await readFile(clock, "utf8"));
    const jump = async (at) => {
      offset = Math.ceil((Date.parse(at) - Date.now() + offset * 1000) / 1000);
      await writeFile(clock + ".new", String(offset));
      await rename(clock + ".new", clock);
      for (const [actor, factor] of [[h, h.mfaOwner], [desk, deskFactor], [manager, managerFactor]]) {
        const cookie = await h.signIn(actor.email ?? h.auth.OWNER_EMAIL);
        await h.cmd("mfa.verify", { code: totp(factor.secret) }, cookie);
        if (actor === h) h.owner = cookie;
        else actor.cookie = cookie;
      }
      member.cookie = await h.signIn(member.email);
    };

    await jump("2031-01-10T12:00:00Z");
    const saleInput = sell(member, sku, "commission-sale", { quantity: 3, expectedCents: 4000, promoCodes: ["STAFFTEST"] });
    const sale = await h.cmd("retail.sell", saleInput, desk.cookie);
    assert.deepEqual(await h.cmd("retail.sell", saleInput, desk.cookie), sale);
    const january = "from=2031-01-01T00:00:00Z&to=2031-01-31T23:59:59.999Z";
    const february = "from=2031-02-01T00:00:00Z&to=2031-02-28T23:59:59.999Z";
    const januaryBefore = await report(january);
    assert.equal(januaryBefore.commissionTotalCents, 667);
    assert.equal(januaryBefore.compensationTotalCents, 667);
    assert.deepEqual(januaryBefore.commissions.map(r => [r.kind, r.staffId, r.retailSaleId, r.commissionRuleId, r.netRetailCents, r.amountCents]),
      [["retail-sale", desk.id, sale.id, rule.id, 4000, 667]]);

    await jump("2031-02-10T12:00:00Z");
    const returnInput = { saleId: sale.id, quantity: 1, restock: true, reason: "One unit returned", requestId: "commission-return" };
    const returned = await h.cmd("retail.return", returnInput, manager.cookie);
    assert.deepEqual(await h.cmd("retail.return", returnInput, manager.cookie), returned);
    assert.deepEqual(await h.cmd("retail.sell", saleInput, desk.cookie), sale, "later replay retains the sale and its rate");
    await h.cmd("retail.return", { ...returnInput, saleId: beforeRule.id, requestId: "commission-legacy-return" }, manager.cookie);
    const flatSale = await h.cmd("retail.sell", sell(member, sku, "commission-flat", { quantity: 2, expectedCents: 4000 }), manager.cookie);

    const feb = await report(february);
    assert.equal(feb.commissionTotalCents, 280);
    assert.equal(feb.compensationTotalCents, 280);
    const reversal = feb.commissions.find(r => r.retailReturnId === returned.id);
    assert.deepEqual([reversal.kind, reversal.staffId, reversal.retailSaleId, reversal.commissionRuleId, reversal.createdAt, reversal.amountCents],
      ["retail-return", desk.id, sale.id, rule.id, returned.createdAt, -222]);
    const ownerJanuary = await report(january);
    assert.deepEqual(ownerJanuary.commissions, januaryBefore.commissions);
    assert.equal(ownerJanuary.commissionTotalCents, 667);
    const seller = await report(february + "&instructorId=" + manager.id, desk.cookie);
    assert.deepEqual(seller.commissions, [reversal]);
    assert.equal(seller.commissionTotalCents, -222);
    const managerReport = await report(february + "&instructorId=" + desk.id, manager.cookie);
    assert.equal(managerReport.commissionTotalCents, 502);
    assert.deepEqual(managerReport.commissions.map(r => [r.retailSaleId, r.mode, r.amountPerUnitCents]), [[flatSale.id, "flat", 251]]);
    assert.equal((await h.send(path, undefined, member.cookie)).status, 403);
    assert.equal((await h.send(path + ".csv", undefined, desk.cookie)).status, 403);

    const staffPage = await h.send("/app/teaching-pay?" + february + "&instructorId=" + manager.id, undefined, desk.cookie);
    assert.equal(staffPage.status, 200);
    assert.match(staffPage.text, /Retail commissions -\$2\.22/);
    assert.doesNotMatch(staffPage.text, /\$5\.02|Publish commission rule|Download pay CSV/);
    const filteredOwnerPage = await h.send("/app/teaching-pay?" + february.replaceAll("Z", ""), undefined, h.owner);
    assert.equal(filteredOwnerPage.status, 200);
    assert.match(filteredOwnerPage.text, /teaching-pay\.csv\?from=2031-02-01/);
    const invalidPeriod = "from=2031-03-01T00:00:00Z&to=2031-02-28T23:59:59.999Z";
    assert.equal((await h.send(path + "?" + invalidPeriod, undefined, desk.cookie)).status, 400);
    const invalidPage = await h.send("/app/teaching-pay?" + invalidPeriod, undefined, desk.cookie);
    assert.match(invalidPage.text, /Enter a valid UTC period/);
    assert.doesNotMatch(invalidPage.text, /data-commission/);

    for (const [period, amounts] of [[january, [667]], [february, [-222, 502]]]) {
      const response = await h.send(path + ".csv?" + period, undefined, h.owner);
      assert.equal(response.status, 200);
      const [columns, ...rows] = parseCsv(response.text);
      assert.deepEqual(rows.map(r => r[columns.indexOf("totalCents")]).sort((a,b) => a-b), amounts);
      const workbook = await readDownload(h, path + ".xlsx?" + period);
      assert.deepEqual(workbook.find(s => s.sheet === "Sources").data, [columns, ...rows]);
      const totals = Object.fromEntries(workbook.find(s => s.sheet === "Totals").data.slice(1));
      assert.equal(totals.compensationTotalCents, amounts.reduce((sum, cents) => sum + cents, 0));
    }
    if (process.env.STRAP_PROOF_DIR || process.env.STRAP_RIGHTS_PROOF_DIR)
      await (await import("./retail-browser.mjs")).retailCommissionBrowser(h, desk.cookie);

    for (const requestId of ["second-partial", "final-partial"]) {
      await h.cmd("retail.return", { ...returnInput, requestId }, manager.cookie);
    }
    const allSeller = await report("instructorId=" + desk.id);
    assert.equal(allSeller.commissionTotalCents, 0, "rounding returns the entire original earning");
    assert.deepEqual(allSeller.commissions.map(r => r.amountCents).sort((a,b) => a-b), [-223, -222, -222, 667]);
  }), { startupToleranceMs: 20_000 }));

test(
  "Inventory reconciles variants, barcode sales, last-unit refusal, transfers, counts and explicit damaged returns through HTTP",
  { timeout: 120000 },
  () =>
    run(async (h) => {
      const { member, supplier } = await init(h),
        small = await h.cmd("retail.sku.add", variant(supplier, "S")),
        large = await h.cmd("retail.sku.add", variant(supplier, "L"));
      const annex = await h.cmd("location.save", {
        name: "Annex",
        timeZone: "America/Los_Angeles",
      });
      const purchase = receive(small, 1, "receive-small");
      const received = await h.cmd("retail.receive", purchase);
      assert.deepEqual(await h.cmd("retail.receive", purchase), received);
      await h.cmd("retail.receive", receive(large, 3, "receive-large"));
      const saleInput = sell(member, small, "last-unit");
      delete saleInput.skuId;
      saleInput.barcode = small.barcode;
      const sale = await h.cmd("retail.sell", saleInput);
      assert.deepEqual(await h.cmd("retail.sell", saleInput), sale);
      const before = (await h.state()).version;
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            { name: "retail.sell", input: sell(member, small, "oversell") },
            h.owner,
          )
        ).status,
        409,
      );
      assert.equal((await h.state()).version, before);
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            { name: "retail.sell", input: { ...saleInput, quantity: 2 } },
            h.owner,
          )
        ).status,
        409,
      );
      const transfer = await h.cmd("retail.transfer", {
        skuId: large.id,
        locationId: "studio",
        toLocationId: annex.id,
        quantity: 2,
        reason: "Restock Annex",
        requestId: "transfer",
      });
      assert.deepEqual(
        transfer.movements.map((m) => m.quantity),
        [-2, 2],
      );
      assert.equal(
        transfer.movements[0].sourceId,
        transfer.movements[1].sourceId,
      );
      const returned = await h.cmd("retail.return", {
        saleId: sale.id,
        quantity: 1,
        restock: false,
        reason: "Torn seam",
        requestId: "damaged",
      });
      assert.equal(returned.amountCents, 2000);
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "retail.return",
              input: {
                saleId: sale.id,
                quantity: 1,
                restock: true,
                reason: "Repeat",
                requestId: "repeat",
              },
            },
            h.owner,
          )
        ).status,
        409,
      );
      await h.cmd("retail.count", {
        skuId: large.id,
        locationId: "studio",
        count: 2,
        reason: "Physical count found one omitted unit",
        requestId: "count",
      });
      let r = await retail(h);
      assert.equal(
        r.stock.find((v) => v.skuId === small.id && v.locationId === "studio")
          .onHand,
        0,
      );
      assert.equal(
        r.stock.find((v) => v.skuId === small.id && v.locationId === "studio")
          .low,
        true,
      );
      assert.equal(
        r.stock.find((v) => v.skuId === large.id && v.locationId === annex.id)
          .onHand,
        2,
      );
      for (const stock of r.stock) {
        const trail = r.movements.filter(
          (m) => m.skuId === stock.skuId && m.locationId === stock.locationId,
        );
        assert.equal(
          stock.onHand,
          trail.reduce((n, m) => n + m.quantity, 0),
        );
        let n = 0;
        for (const m of trail) {
          assert.equal(m.before, n);
          n += m.quantity;
          assert.equal(m.after, n);
        }
      }
      assert.equal(
        r.movements.find((m) => m.sourceId === returned.id).quantity,
        0,
      );
      assert.equal(
        (
          await h.send(
            "/api/strap/retail?barcode=" + small.barcode,
            undefined,
            h.owner,
          )
        ).value.lookup.id,
        small.id,
      );
      const wrongPrice = await h.send(
        "/api/strap/command",
        {
          name: "retail.sell",
          input: sell(member, large, "wrong-price", { expectedCents: 1999 }),
        },
        h.owner,
      );
      assert.equal(wrongPrice.status, 409);
      await denied(
        h,
        "retail.receive",
        receive(small, 1, "member-denied"),
        member.cookie,
      );
      const instructor = await h.person("Teacher", "instructor");
      await denied(
        h,
        "retail.transfer",
        { skuId: large.id, quantity: 1 },
        instructor.cookie,
      );
      for (const cookie of [member.cookie, instructor.cookie]) {
        assert.equal(
          (await h.send("/api/strap/retail", undefined, cookie)).status,
          403,
        );
        assert.equal((await h.state(cookie)).retail, null);
      }
      const revenue = (
        await h.send("/api/strap/reports/revenue", undefined, h.owner)
      ).value;
      assert.equal(revenue.totals.netSalesCents, 0);
      assert.equal(revenue.totals.netCollectionsCents, 0);
      assert.ok(revenue.sources.some((x) => x.id === sale.chargeId));
      assert.ok(revenue.sources.some((x) => x.id === returned.paymentId));
      const exit = (await h.send("/api/strap/exit.json", undefined, h.owner))
          .value,
        records = exit.tables.st_records.map((r) => ({
          kind: r.kind,
          data: JSON.parse(r.data),
        }));
      for (const kind of [
        "sku",
        "supplier",
        "stockReceipt",
        "stockMovement",
        "retailSale",
        "retailReturn",
        "retailAction",
      ])
        assert.ok(
          records.some((r) => r.kind === kind),
          kind + " is portable",
        );
      await (await import("./staff-rights-cases.mjs")).staffRetailRights(h);
      if (process.env.STRAP_PROOF_DIR)
        await (
          await import("./retail-browser.mjs")
        ).retailBrowser(h, { member, small, large });
    }),
);

test(
  "Drawer float, cash sales and refund, paid movement, denomination shortage and audited manager correction reconcile native receipts",
  { timeout: 120000 },
  () =>
    run(async (h) => {
      const { member, supplier } = await init(h),
        sku = await h.cmd("retail.sku.add", variant(supplier, "M", 3000));
      await h.cmd("retail.receive", receive(sku, 5, "drawer-stock"));
      const session = await h.cmd("drawer.open", {
        locationId: "studio",
        register: "Front desk",
        floatCents: 15000,
        requestId: "open",
      });
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "drawer.open",
              input: {
                locationId: "studio",
                register: "Front desk",
                floatCents: 0,
                requestId: "duplicate",
              },
            },
            h.owner,
          )
        ).status,
        409,
      );
      const first = await h.cmd(
        "retail.sell",
        sell(member, sku, "cash-1", { tender: "cash", sessionId: session.id }),
      );
      await h.cmd(
        "retail.sell",
        sell(member, sku, "cash-2", { tender: "cash", sessionId: session.id }),
      );
      await h.cmd(
        "retail.sell",
        sell(member, sku, "external", { sessionId: session.id }),
      );
      await h.cmd("retail.return", {
        saleId: first.id,
        quantity: 1,
        restock: true,
        reason: "Unworn return",
        sessionId: session.id,
        requestId: "cash-refund",
      });
      await h.cmd("drawer.cash", {
        sessionId: session.id,
        kind: "paid_in",
        amountCents: 200,
        reason: "Petty cash replenishment",
        requestId: "paid-in",
      });
      const paid = await h.cmd("drawer.cash", {
        sessionId: session.id,
        kind: "paid_out",
        amountCents: 1200,
        reason: "Courier postage",
        requestId: "paid-out",
      });
      assert.equal(paid.reason, "Courier postage");
      const close = {
        sessionId: session.id,
        denominations: [
          { cents: 10000, count: 1 },
          { cents: 5000, count: 1 },
          { cents: 1000, count: 1 },
          { cents: 500, count: 1 },
        ],
        reason: "Count verified twice; five dollars short",
        requestId: "close",
      };
      const report = await h.cmd("drawer.close", close);
      assert.equal(report.expectedCents, 17000);
      assert.equal(report.countedCents, 16500);
      assert.equal(report.varianceCents, -500);
      assert.deepEqual(await h.cmd("drawer.close", close), report);
      const version = (await h.state()).version;
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "retail.sell",
              input: sell(member, sku, "closed", {
                tender: "cash",
                sessionId: session.id,
              }),
            },
            h.owner,
          )
        ).status,
        409,
      );
      assert.equal((await h.state()).version, version);
      await denied(
        h,
        "drawer.reopen",
        {
          sessionId: session.id,
          reason: "Not authorized",
          requestId: "denied",
        },
        member.cookie,
      );
      await h.cmd("member.record.grant", {
        personId: member.id,
        enabled: true,
        memberIds: [member.id],
        canCreate: false,
      });
      const frontDesk = await h.signIn(member.email);
      await h.enroll(frontDesk);
      await denied(
        h,
        "drawer.reopen",
        {
          sessionId: session.id,
          reason: "Front desk cannot reopen",
          requestId: "desk-denied",
        },
        frontDesk,
      );
      const correction={
        sessionId: session.id,
        countedCents: 17000,
        reason: "Found five dollars beneath cash tray",
        requestId: "adjust",
      };
      const raced=await Promise.all([0,1].map(()=>h.send('/api/strap/command',{name:'drawer.adjust',input:correction},h.owner)));
      assert.ok(raced.some(result=>result.status===200),'one reviewed correction commits');
      assert.ok(raced.every(result=>[200,409].includes(result.status)),'a conflicting transaction may require a retry');
      const adjusted = await h.cmd("drawer.adjust",correction);
      assert.equal(adjusted.before, 16500);
      assert.equal(adjusted.after, 17000);
      assert.ok(adjusted.actorId);
      const r = await retail(h),
        saved = r.sessions.find((s) => s.id === session.id);
      assert.equal(saved.varianceCents, 0);
      assert.equal(
        saved.entries.filter((e) => e.kind === "paid_out")[0].reason,
        "Courier postage",
      );
      assert.equal(r.adjustments.length, 1);
      const date = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/New_York",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date()),
        day = (
          await h.send("/api/strap/retail/day?date=" + date, undefined, h.owner)
        ).value;
      assert.equal(
        day.totals.find((t) => t.tender === "cash").amountCents,
        3000,
      );
      assert.equal(
        day.totals.find((t) => t.tender === "external").amountCents,
        3000,
      );
      assert.equal(day.sources.length, 4);
      const csv = await h.send(
        "/api/strap/retail/day.csv?date=" + date,
        undefined,
        h.owner,
      );
      assert.equal(csv.status, 200);
      assert.equal(csv.text.trim().split("\n").length, 5);
      assert.equal(
        (
          await h.send(
            "/api/strap/retail/day.csv?date=" + date,
            undefined,
            frontDesk,
          )
        ).status,
        403,
      );
      const exit = (await h.send("/api/strap/exit.json", undefined, h.owner))
        .value;
      for (const kind of ["drawerSession", "drawerEntry", "drawerAdjustment"])
        assert.ok(exit.tables.st_records.some((r) => r.kind === kind));
      const reopened = await h.cmd("drawer.reopen", {
        sessionId: session.id,
        reason: "Manager recount with retained transaction history",
        requestId: "manager-reopen",
      });
      assert.equal(reopened.status, "open");
      const {auditDownload}=await import('./studio-audit-cases.mjs');
      const auditQuery=new URLSearchParams({auditRight:'drawer',auditActor:(await h.state()).actor.id});
      const audit=await auditDownload(h,auditQuery);
      assert.equal(audit.length,2,'count adjustment and reopen each join once');
      const count=audit.find(row=>row.command==='drawer.adjust'),reopen=audit.find(row=>row.command==='drawer.reopen');
      assert.deepEqual([count.id,count.sourceId,count.before,count.after,count.actorRole,count.reason,count.version],[adjusted.id,adjusted.id,16500,17000,'owner','Found five dollars beneath cash tray',3]);
      assert.deepEqual([reopen.before.status,reopen.before.countedCents,reopen.after.status,reopen.after.countedCents,reopen.version],['closed',17000,'open',null,4]);
      assert.equal(reopen.after.id,session.id);assert.equal(reopen.actorId,adjusted.actorId);
      assert.equal(reopen.reason,'Manager recount with retained transaction history');
      assert.equal(new Set(audit.map(row=>row.sourceId)).size,2);
      assert.ok(audit.every(row=>row.sessionId===session.id&&row.locationId==='studio'&&row.sourceKind==='drawerAdjustment'));
      const observer=await h.person('DrawerObserver');
      const beforeReplay=(await h.state()).version;
      assert.deepEqual(await h.cmd('drawer.adjust',{sessionId:session.id,countedCents:17000,reason:'Found five dollars beneath cash tray',requestId:'adjust'}),adjusted);
      assert.deepEqual(await h.cmd('drawer.reopen',{sessionId:session.id,reason:'Manager recount with retained transaction history',requestId:'manager-reopen'}),reopened);
      assert.deepEqual(await auditDownload(h,auditQuery),audit);
      assert.equal((await h.state()).version,beforeReplay);
      const changedReplay=await h.send('/api/strap/command',{name:'drawer.adjust',input:{...correction,countedCents:1}},h.owner);
      assert.equal(changedReplay.status,409);assert.equal(changedReplay.value.error,'retail_request_changed');
      for(const cookie of [observer.cookie,frontDesk])for(const command of ['drawer.adjust','drawer.reopen'])await denied(h,command,{sessionId:session.id,countedCents:1,reason:'Unauthorized rewrite',requestId:command},cookie);
      for(const path of ['/api/strap/staff-history','/api/strap/staff-history.csv']) {
        assert.equal((await h.send(path,undefined,frontDesk)).status,403);
        assert.equal((await h.send(path,{id:count.id,after:0},h.owner)).status,404);
      }
      assert.equal((await h.state()).version,beforeReplay);
      await(await import('./staff-actions-browser.mjs')).studioAuditBrowser(h,{drawer:true,query:auditQuery});
      // Old reopens carried no resulting snapshot or role. Keep that absence,
      // even though today's drawer and current owner could supply guesses.
      const old=JSON.parse((await h.send('/api/strap/exit.json',undefined,h.owner)).value.tables.st_records.find(row=>row.id===reopen.id).data);
      delete old.after;delete old.actorRole;delete old.version;
      await h.db.prepare('UPDATE st_records SET data=? WHERE id=?').bind(JSON.stringify(old),old.id).run();
      await h.db.prepare("DELETE FROM st_records WHERE kind='retailAction' AND json_extract(data,'$.sourceId')=?").bind(old.id).run();
      const historical=(await auditDownload(h,new URLSearchParams({auditCommand:'drawer.reopen'})))[0];
      assert.deepEqual([historical.after,historical.actorRole,historical.version],[null,null,null]);
      await h.cmd("drawer.close", {
        sessionId: session.id,
        denominations: [{ cents: 1000, count: 17 }],
        reason: "Recount complete",
        requestId: "reclose",
      });
      if (process.env.STRAP_PROOF_DIR)
        await (
          await import("./retail-browser.mjs")
        ).drawerBrowser(h, session.id);
    }),
);

test(
  "Gift liability follows partial discounted redemption, code limits, original-value refund and final once-only desk redemption",
  { timeout: 120000 },
  () =>
    run(async (h) => {
      const { member, supplier } = await init(h),
        sku = await h.cmd("retail.sku.add", variant(supplier, "Gift", 5000)),
        last = await h.cmd("retail.sku.add", variant(supplier, "Final", 6000));
      await h.cmd("retail.receive", receive(sku, 5, "gift-stock"));
      await h.cmd("retail.receive", receive(last, 2, "gift-final-stock"));
      const gift = await h.cmd("retail.gift.issue", {
        personId: member.id,
        recipientId: member.id,
        amountCents: 10000,
        tender: "external",
        reference: "synthetic-strap-104",
        requestId: "gift",
      });
      const promo = {
        code: "WELCOME",
        amountCents: 1000,
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 86400000).toISOString(),
        maxUses: 1,
        perMember: 1,
        stackable: false,
        skuId: sku.id,
        requestId: "promotion",
      };
      const promotion = await h.cmd("retail.promotion.add", promo);
      const firstInput = sell(member, sku, "gift-first", {
          tender: "gift",
          giftCardId: gift.id,
          promoCodes: ["WELCOME"],
          expectedCents: 4000,
        }),
        first = await h.cmd("retail.sell", firstInput);
      assert.equal(first.amountCents, 4000);
      assert.equal(first.discountCents, 1000);
      assert.deepEqual(await h.cmd("retail.sell", firstInput), first);
      let r = await retail(h);
      assert.equal(r.gifts.cards[0].balanceCents, 6000);
      assert.equal(r.gifts.liabilityCents, 6000);
      assert.equal(
        r.gifts.uses.filter((u) => u.promotionId === promotion.id).length,
        1,
      );
      const version = (await h.state()).version;
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "retail.sell",
              input: {
                ...firstInput,
                requestId: "second-code-use",
                reference: "synthetic-strap-108",
              },
            },
            h.owner,
          )
        ).status,
        409,
      );
      assert.equal((await h.state()).version, version);
      const deskPerson = await h.person("GiftDesk");
      const grant = {personId:deskPerson.id,enabled:true,sale:true,refund:false,memberIds:[member.id],locationIds:["studio"]};
      await h.cmd("retail.staff.grant",grant);
      const giftDesk=await h.signIn(deskPerson.email);
      await h.enroll(giftDesk);
      await denied(h,"retail.gift.adjust",{giftCardId:gift.id,amountCents:1,reason:"No refund right",requestId:"real-desk-denied"},giftDesk);
      const hidden=(await h.send("/api/strap/retail",undefined,giftDesk)).value;
      assert.equal(hidden.gifts.cards.length,1);
      assert.equal(hidden.gifts.cards[0].reference,undefined);
      assert.equal(hidden.gifts.cards[0].balanceCents,6000);
      assert.equal((await h.send("/api/strap/retail?giftCardId="+gift.id,undefined,member.cookie)).status,403);
      const stranger=await h.person("OtherGiftRecipient");
      await denied(h,"retail.sell",sell(stranger,last,"foreign-recipient",{tender:"gift",giftCardId:gift.id}),giftDesk);
      const finalInput = sell(member, last, "gift-final", {
          tender: "gift",
          giftCardId: gift.id,
        }),
        final = await h.cmd("retail.sell", finalInput, giftDesk);
      assert.deepEqual(await h.cmd("retail.sell", finalInput, giftDesk), final);
      const audit=(await h.state()).staffActions.filter(a=>a.command==="retail.sell" && a.after.id===final.id);
      assert.equal(audit.length,1);
      assert.equal(audit[0].actorRole,"front-desk");
      assert.equal(audit[0].personId,member.id);
      assert.equal(audit[0].right,"sale");
      assert.equal(audit[0].channel,"desk");
      await h.cmd("retail.staff.grant",{...grant,sale:false});
      await denied(h,"retail.sell",finalInput,giftDesk);
      await h.cmd("retail.staff.grant",grant);
      assert.equal((await retail(h)).gifts.liabilityCents, 0);
      await h.cmd("retail.return", {
        saleId: first.id,
        quantity: 1,
        restock: true,
        reason: "Unused gift purchase return",
        requestId: "gift-return",
      });
      r = await retail(h);
      assert.equal(r.gifts.liabilityCents, 4000);
      assert.equal(
        r.gifts.entries.filter((e) => e.kind === "return")[0].amountCents,
        4000,
      );
      const report = (
        await h.send("/api/strap/reports/revenue", undefined, h.owner)
      ).value;
      assert.equal(report.totals.netSalesCents, 6000);
      assert.equal(report.totals.netCollectionsCents, 10000);
      assert.equal(report.totals.refundsCents, 0);
      assert.ok(report.sources.some((s) => s.kind === "gift-liability"));
      assert.ok(report.sources.some((s) => s.kind === "gift-redemption"));
      await h.cmd("member.record.grant", {
        personId: member.id,
        enabled: true,
        memberIds: [member.id],
        canCreate: false,
      });
      const desk = await h.signIn(member.email);
      await h.enroll(desk);
      await denied(
        h,
        "retail.gift.adjust",
        {
          giftCardId: gift.id,
          amountCents: 1,
          reason: "No refund right",
          requestId: "denied-adjust",
        },
        desk,
      );
      await h.cmd("retail.gift.adjust", {
        giftCardId: gift.id,
        amountCents: -100,
        reason: "Correct agreed gift value",
        requestId: "adjust-gift",
      });
      assert.equal((await retail(h)).gifts.liabilityCents, 3900);
      const trail=(await retail(h)).gifts.entries.find(e=>e.reason==="Correct agreed gift value");
      assert.deepEqual([trail.before,trail.after,trail.amountCents],[4000,3900,-100]);
      assert.ok(trail.actorId);
      const beforeIneligible=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"retail.sell",input:sell(member,last,"ineligible-code",{promoCodes:["WELCOME"],expectedCents:5000})},h.owner)).status,409);
      assert.equal((await h.state()).version,beforeIneligible);
      const second = await h.cmd("retail.promotion.add", {
        ...promo,
        code: "SECOND",
        maxUses: 2,
        requestId: "second-promo",
      });
      const stack = await h.send(
        "/api/strap/command",
        {
          name: "retail.sell",
          input: sell(member, sku, "stack", {
            promoCodes: [promotion.code, second.code],
            expectedCents: 3000,
          }),
        },
        h.owner,
      );
      assert.equal(stack.status, 409);
      await h.cmd("retail.sell",sell(member,sku,"member-promo-once",{promoCodes:[second.code],expectedCents:4000}));
      const beforeLimit=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"retail.sell",input:sell(member,sku,"member-promo-twice",{promoCodes:[second.code],expectedCents:4000})},h.owner)).status,409);
      assert.equal((await h.state()).version,beforeLimit);
      await h.cmd("retail.sell",sell(stranger,sku,"global-promo-last",{promoCodes:[second.code],expectedCents:4000}));
      const third=await h.person("ThirdGiftRecipient"), beforeGlobal=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"retail.sell",input:sell(third,sku,"global-promo-over",{promoCodes:[second.code],expectedCents:4000})},h.owner)).status,409);
      assert.equal((await h.state()).version,beforeGlobal);
      const expired = await h.cmd("retail.promotion.add", {
        ...promo,
        code: "EXPIRED",
        startsAt: new Date(Date.now() - 120000).toISOString(),
        endsAt: new Date(Date.now() - 60000).toISOString(),
        requestId: "expired",
      });
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "retail.sell",
              input: sell(member, sku, "expired", {
                promoCodes: [expired.code],
                expectedCents: 4000,
              }),
            },
            h.owner,
          )
        ).status,
        409,
      );
      const refund = await h.cmd("retail.gift.refund", {
        giftCardId: gift.id,
        amountCents: 1000,
        reason: "Refund part of remaining original funding",
        reference: "synthetic-strap-105",
        requestId: "funding-refund",
      });
      assert.equal(refund.tender, "external");
      const refundInput={giftCardId:gift.id,amountCents:1000,reason:"Refund part of remaining original funding",reference:"synthetic-strap-105",requestId:"funding-refund"};
      assert.deepEqual(await h.cmd("retail.gift.refund",refundInput),refund);
      const beforeRefund=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"retail.gift.refund",input:{...refundInput,amountCents:4000,requestId:"over-refund"}},h.owner)).status,409);
      assert.equal((await h.state()).version,beforeRefund);
      assert.equal((await retail(h)).gifts.liabilityCents, 2900);
      const privateGift=await h.cmd("retail.gift.issue",{personId:stranger.id,recipientId:stranger.id,amountCents:1000,tender:"external",reference:"synthetic-strap-140",requestId:"private-gift"});
      assert.ok(!(await h.send("/api/strap/retail",undefined,giftDesk)).value.gifts.cards.some(c=>c.id===privateGift.id));
      await h.cmd("retail.staff.grant",{...grant,refund:true});
      await denied(h,"retail.gift.adjust",{giftCardId:privateGift.id,personId:member.id,locationId:"studio",amountCents:1,reason:"Spoofed recipient",requestId:"spoof-adjust"},giftDesk);
      await denied(h,"retail.gift.refund",{giftCardId:privateGift.id,personId:member.id,locationId:"studio",amountCents:1,reason:"Spoofed recipient",reference:"synthetic-strap-141",requestId:"spoof-refund"},giftDesk);
      await h.cmd("retail.staff.grant",grant);
      if (process.env.STRAP_PROOF_DIR)
        await (await import("./retail-browser.mjs")).giftBrowser(h, gift.id, {cookie:giftDesk,member,last});
    }),
);

test(
  "Retail, drawer and clock money doors require owner second-factor enrollment and refuse agent execution without writes",
  { timeout: 120000 },
  () =>
    run(
      async (h) => {
        await h.confirmSetup(h.owner);
        for (const [name, input] of [
          ["retail.gift.issue", {}],
          ["retail.return", {}],
          ["drawer.open", {}],
          ["clock.approve", {}],
          ["clock.in", {}],
        ]) {
          const before = (await h.state()).version,
            r = await h.send("/api/strap/command", { name, input }, h.owner);
          assert.equal(r.status, 403);
          assert.equal(r.value.error, "mfa_enrollment_required");
          assert.equal((await h.state()).version, before);
        }
        for (const path of [
          "/app/retail",
          "/api/strap/retail",
          "/app/time-clock",
          "/api/strap/time-clock",
          "/api/strap/retail/day.csv?date=2026-10-23",
          "/api/strap/time-clock.csv",
        ])
          assert.equal((await h.send(path, undefined, h.owner)).status, 403);
        await h.enroll(h.owner);
        const key = await h.cmd("agent.create", {
          label: "Synthetic retail preparation",
        });
        for (const name of [
          "retail.gift.issue",
          "retail.sell",
          "drawer.adjust",
          "clock.approve",
        ]) {
          const before = (await h.state()).version;
          const r = await h.send(
            "/api/strap/agent/command",
            { name, input: { requestId: "synthetic-strap-100" } },
            "",
            { authorization: "Bearer " + key.token },
          );
          assert.equal(r.status, 403);
          assert.equal((await h.state()).version, before);
        }
      },
      { mfa: false },
    ),
);
