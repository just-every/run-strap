import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import { fixedClock } from "./fixed-clock.mjs";
import { run } from "./harness.mjs";
import { emailStepUp } from "./mfa-helpers.mjs";

test(
  "Staff clock two shifts, retain corrections, require independent scoped approval and export only approved hours",
  { timeout: 120000 },
  () =>
    run(async (h) => {
      await h.confirmSetup(h.owner);
      await h.cmd("studio.save", {
        location: "Brooklyn",
        timeZone: "America/New_York",
      });
      const coach = await h.person("Coach", "instructor"),
        other = await h.person("Other", "instructor"),
        manager = await h.person("Manager"),
        annex = await h.cmd("location.save", {
          name: "Annex",
          timeZone: "America/Los_Angeles",
        });
      const first = await h.cmd(
        "clock.in",
        { locationId: "studio", job: "Teaching", requestId: "first-in" },
        coach.cookie,
      );
      let shift = await h.cmd(
        "clock.break.start",
        { shiftId: first.id, revision: 0, requestId: "break-start" },
        coach.cookie,
      );
      shift = await h.cmd(
        "clock.break.end",
        { shiftId: first.id, revision: shift.revision, requestId: "break-end" },
        coach.cookie,
      );
      shift = await h.cmd(
        "clock.out",
        { shiftId: first.id, revision: shift.revision, requestId: "first-out" },
        coach.cookie,
      );
      const second = await h.cmd(
          "clock.in",
          { locationId: "studio", job: "Front desk", requestId: "second-in" },
          coach.cookie,
        ),
        endAt = new Date(Date.now() - 3600000).toISOString(),
        startAt = new Date(Date.parse(endAt) - 9 * 3600000).toISOString();
      const correction = await h.cmd(
        "clock.correction.request",
        {
          shiftId: second.id,
          revision: 0,
          startAt,
          endAt,
          breakMinutes: 30,
          reason: "Forgot clock-out after desk shift",
          requestId: "correction",
        },
        coach.cookie,
      );
      assert.equal(correction.original.endAt, null);
      const version = (await h.state()).version;
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "clock.approve",
              input: {
                shiftId: second.id,
                revision: 1,
                requestId: "self-approval",
              },
            },
            coach.cookie,
          )
        ).status,
        403,
      );
      assert.equal((await h.state()).version, version);
      await h.cmd("manager.grant", { id: manager.id, locationIds: [annex.id] });
      await h.cmd("clock.approver.grant", { personId: manager.id, enabled:true });
      manager.cookie = await h.signIn(manager.email);
      await h.enroll(manager.cookie);
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "clock.approve",
              input: {
                shiftId: second.id,
                revision: 1,
                exceptionReason: "Outside location",
                requestId: "other-location",
              },
            },
            manager.cookie,
          )
        ).status,
        403,
      );
      assert.equal((await h.state()).version, version + 1);
      assert.equal((await h.send("/api/strap/time-clock",undefined,manager.cookie)).value.shifts.length, 0);
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "clock.approve",
              input: {
                shiftId: second.id,
                revision: 1,
                requestId: "no-overtime-reason",
              },
            },
            h.owner,
          )
        ).status,
        400,
      );
      assert.equal(
        (await h.send("/api/strap/time-clock.csv", undefined, h.owner)).text
          .trim()
          .split("\n").length,
        1,
      );
      const input = {
          shiftId: second.id,
          revision: 1,
          exceptionReason: "Reviewed extra desk coverage",
          requestId: "approve",
        },
        approval = await h.cmd("clock.approve", input);
      assert.deepEqual(await h.cmd("clock.approve", input), approval);
      assert.equal(approval.minutes, 510);
      assert.equal(approval.reviewThresholdExceeded, true);
      const clock = (
        await h.send("/api/strap/time-clock", undefined, coach.cookie)
      ).value;
      assert.equal(clock.shifts.length, 2);
      assert.equal(clock.shifts.find((r) => r.id === second.id).endAt, null);
      assert.equal(
        clock.shifts.find((r) => r.id === second.id).effective.endAt,
        endAt,
      );
      assert.equal(clock.corrections[0].status, "approved");
      assert.ok(
        clock.events.some(
          (e) => e.shiftId === first.id && e.action === "break.end",
        ),
      );
      assert.equal(
        (await h.send("/api/strap/time-clock", undefined, other.cookie)).value
          .shifts.length,
        0,
      );
      assert.equal(
        (await h.send("/api/strap/time-clock.csv", undefined, coach.cookie))
          .status,
        403,
      );
      const csv = (
        await h.send("/api/strap/time-clock.csv", undefined, h.owner)
      ).text;
      assert.equal(csv.trim().split("\n").length, 2);
      assert.ok(csv.includes(second.id));
      assert.ok(!csv.includes(first.id));
      assert.ok(csv.includes("510"));
      const portable = (
        await h.send("/api/strap/exit.json", undefined, h.owner)
      ).value;
      for (const kind of [
        "clockShift",
        "clockEvent",
        "clockCorrection",
        "clockApproval",
        "clockRequest",
      ])
        assert.ok(portable.tables.st_records.some((r) => r.kind === kind));
      await h.cmd("manager.grant", {id:manager.id,locationIds:["studio"]});
      assert.equal((await h.send("/api/strap/time-clock",undefined,manager.cookie)).value.shifts.length,2);
      const managerApproval = await h.cmd("clock.approve", {shiftId:first.id,revision:shift.revision,requestId:"manager-approve"},manager.cookie);
      assert.equal(managerApproval.approvedBy,(await h.send("/auth/session",undefined,manager.cookie)).value.operator.id);
      await h.cmd("manager.grant", {id:manager.id,locationIds:[annex.id]});
      const movedVersion=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"clock.approve",input:{shiftId:first.id,revision:shift.revision,requestId:"manager-approve"}},manager.cookie)).status,403);
      assert.equal((await h.state()).version,movedVersion);
      await h.cmd("manager.grant", {id:manager.id,locationIds:["studio"]});
      await h.cmd("clock.approver.grant", {personId:manager.id,enabled:false});
      const revokedVersion=(await h.state()).version;
      assert.equal((await h.send("/api/strap/command",{name:"clock.approve",input:{shiftId:first.id,revision:0,requestId:"revoked"}},manager.cookie)).status,403);
      assert.equal((await h.state()).version,revokedVersion);
      await h.cmd("clock.approver.grant", {personId:manager.id,enabled:true});
      const ownShift = await h.cmd("clock.in", {
        locationId: "studio",
        job: "Owner desk",
        requestId: "owner-in",
      });
      const beforeSelf = (await h.state()).version;
      assert.equal(
        (
          await h.send(
            "/api/strap/command",
            {
              name: "clock.approve",
              input: {
                shiftId: ownShift.id,
                revision: 0,
                requestId: "owner-self-approval",
              },
            },
            h.owner,
          )
        ).status,
        403,
      );
      assert.equal((await h.state()).version, beforeSelf);
      await h.cmd("clock.correction.request", {shiftId:ownShift.id,revision:0,startAt:"2026-01-05T14:00:00Z",endAt:"2026-01-05T15:00:00Z",breakMinutes:0,reason:"Missed owner clock-out",requestId:"owner-correct"});
      await emailStepUp(h,h.owner,"owner:transfer");
      assert.equal((await h.send("/auth/invite",{email:"second@studio.example",displayName:"Second Owner",role:"owner"},h.owner)).status,202);
      const secondOwner=await h.signIn("second@studio.example");
      await h.enroll(secondOwner);
      const independent=await h.cmd("clock.approve",{shiftId:ownShift.id,revision:1,requestId:"independent-owner"},secondOwner);
      assert.notEqual(independent.approvedBy,ownShift.actorId);
      // Fixed historical local-week fixtures avoid dependence on today's week or midnight.
      for(let day=5;day<=10;day++) {
        const hours=day===10?1:8, startAt=`2026-01-${String(day).padStart(2,"0")}T14:00:00Z`;
        const entry=await h.cmd("clock.in",{job:"Weekly review",requestId:"week-in-"+day},coach.cookie);
        await h.cmd("clock.correction.request",{shiftId:entry.id,revision:0,startAt,endAt:new Date(Date.parse(startAt)+hours*3600000).toISOString(),breakMinutes:0,reason:"Historical shift",requestId:"week-correct-"+day},coach.cookie);
        const input={shiftId:entry.id,revision:1,requestId:"week-approve-"+day};
        if(day===10) {
          const before=(await h.state()).version;
          assert.equal((await h.send("/api/strap/command",{name:"clock.approve",input},h.owner)).status,400);
          assert.equal((await h.state()).version,before);
          input.exceptionReason="Reviewed 41 approved studio-local-week hours";
        }
        const approved=await h.cmd("clock.approve",input);
        assert.equal(approved.reviewThresholdExceeded,day===10);
        assert.equal(approved.week,"2026-01-05");
      }
      if (process.env.STRAP_PROOF_DIR)
        await (
          await import("./staff-time-browser.mjs")
        ).staffTimeBrowser(h, coach, manager);
    }),
);

test("STAFF-004: the approved pay-period preview and CSV reconcile each worker in cents and minutes",
  { timeout: 120000 }, t => fixedClock(t,import.meta.url,"2026-11-09T12:00:00Z",() => run(async h => {
    await h.confirmSetup(h.owner);
    await h.cmd("studio.save", {location:"Brooklyn",timeZone:"America/New_York"});
    const coach = await h.person("Coach","instructor"), contractor = await h.person("Contractor","instructor"),
      trainee = await h.person("Trainee","instructor");
    const from = "2026-11-08", to = "2026-11-09", query = `?from=${from}&to=${to}`;
    const page = "/app/payroll"+query, api = "/api/strap/payroll"+query, download = "/api/strap/payroll.csv"+query;
    const preview = async () => {
      const response = await h.send(api,undefined,h.owner);
      assert.equal(response.status,200,response.text);
      return response.value;
    };
    const postForm = async (name, fields) => {
      const response = await h.mf.dispatchFetch(h.origin+`/app/action?name=${name}&returnTo=${encodeURIComponent(page)}`,{
        method:"POST", redirect:"manual", headers:{origin:h.origin,cookie:h.owner,"content-type":"application/x-www-form-urlencoded"},
        body:new URLSearchParams(fields),
      });
      assert.equal(response.status,303);
      assert.equal(response.headers.get("location"),page);
    };
    const clock = async (worker, key, startAt, endAt, breakMinutes, approve = true) => {
      const shift = await h.cmd("clock.in",{job:"Studio coverage",requestId:key+"-in"},worker.cookie);
      const corrected = await h.cmd("clock.correction.request",{
        shiftId:shift.id,revision:0,startAt,endAt,breakMinutes,reason:"Verified time sheet",requestId:key+"-correction",
      },worker.cookie);
      const approval = approve ? await h.cmd("clock.approve",{shiftId:shift.id,revision:corrected.revision,requestId:key+"-approve"}) : null;
      return {shift,approval};
    };
    const included = await clock(coach,"included","2026-11-09T03:30:00Z","2026-11-09T05:30:00Z",17);
    const outside = await clock(coach,"outside","2026-11-08T04:59:00Z","2026-11-08T05:59:00Z",0);
    const pending = await clock(coach,"pending","2026-11-09T06:00:00Z","2026-11-09T07:00:00Z",0);
    const correction = await h.cmd("clock.correction.request",{
      shiftId:pending.shift.id,revision:2,startAt:"2026-11-09T06:00:00Z",endAt:"2026-11-09T07:10:00Z",
      breakMinutes:5,reason:"Late time sheet correction",requestId:"pending-followup",
    },coach.cookie);
    const unapproved = await clock(trainee,"unapproved","2026-11-09T05:00:00Z","2026-11-09T06:00:00Z",0,false);
    await h.cmd("clock.in",{job:"Open shift",requestId:"open"},contractor.cookie);
    assert.equal(included.approval.minutes,103);

    for (const [instructor, rateCents] of [[coach,4137],[contractor,2751]]) {
      await h.cmd("pay.rule.save",{
        instructorId:instructor.id,effectiveAt:"2026-11-09T13:00:00Z",mode:"flat-class",rateCents,minimumCents:0,cancellation:{treatment:"none"},
      });
    }
    const draft = await h.cmd("classes.prepare",{week:"2026-11-09",classes:[
      {title:"Morning Pilates",room:"Main",instructorId:coach.id,capacity:4,start:"2026-11-09T09:00:00-05:00",end:"2026-11-09T09:40:00-05:00"},
      {title:"Morning Yoga",room:"Main",instructorId:contractor.id,capacity:4,start:"2026-11-09T10:00:00-05:00",end:"2026-11-09T10:40:00-05:00"},
    ]});
    const taught = (await h.cmd("classes.publish",{id:draft.id})).classes;
    const clockFile = process.env.STRAP_RECOVERY_CLOCK;
    await writeFile(clockFile+".new",String(Number(await readFile(clockFile,"utf8")) + 4*3600));
    await rename(clockFile+".new",clockFile);
    await h.cmd("pay.adjust",{classId:taught[0].id,amountCents:-113,reason:"Agreed teaching-pay adjustment",requestId:"payroll-adjustment"});

    const beforeClassification = await preview();
    assert.equal(beforeClassification.ready,false);
    assert.equal(beforeClassification.rows.length,2);
    await h.cmd("pay.period.approve",{from,to,fingerprint:beforeClassification.fingerprint},h.owner,409);
    assert.equal((await h.send(download,undefined,h.owner)).status,409);
    await h.cmd("pay.worker.classify",{workerId:coach.id,classification:"W-2"},coach.cookie,403);
    await h.cmd("pay.worker.classify",{workerId:coach.id,classification:"unknown"},h.owner,400);
    await postForm("pay.worker.classify",{workerId:coach.id,classification:"W-2"});
    await h.cmd("pay.worker.classify",{workerId:contractor.id,classification:"1099"});
    for (const door of [page,api,download]) assert.equal((await h.send(door,undefined,coach.cookie)).status,403);
    assert.equal((await h.send(api,undefined)).status,401);
    const freshOwner = await h.signIn(h.auth.OWNER_EMAIL);
    for (const door of [page,api,download]) assert.equal((await h.send(door,undefined,freshOwner)).status,403);
    await h.cmd("pay.worker.classify",{workerId:coach.id,classification:"1099"},freshOwner,403);
    assert.equal((await h.send("/api/strap/payroll?from=2026-02-30&to="+to,undefined,h.owner)).status,400);
    assert.equal((await h.send("/api/strap/payroll?from="+to+"&to="+from,undefined,h.owner)).status,400);

    const review = await preview(), approvalInput = {from,to,fingerprint:review.fingerprint};
    assert.equal(review.ready,true);
    assert.equal(review.approval,null);
    assert.deepEqual(Object.fromEntries(review.rows.map(row => [row.workerId,[
      row.classification,row.teachingCompensationCents,row.approvedClockMinutes,
    ]])),{[coach.id]:["W-2",4024,103],[contractor.id]:["1099",2751,0]});
    assert.deepEqual(review.rows.flatMap(row => row.clock.map(entry => entry.shiftId)),[included.shift.id]);
    assert.equal((await h.send("/app",undefined,h.owner)).text.includes('href="/app/payroll"'),true);
    const reviewPage = await h.send(page,undefined,h.owner);
    assert.equal(reviewPage.status,200);
    assert.match(reviewPage.text,/Approve pay period/);
    assert.match(reviewPage.text,/\$40\.24/);
    assert.match(reviewPage.text,/103 min/);
    assert.doesNotMatch(reviewPage.text,/Download payroll CSV/);
    await h.cmd("pay.period.approve",approvalInput,freshOwner,403);
    await postForm("pay.period.approve",approvalInput);

    const approved = await preview();
    assert.equal(approved.approval.fingerprint,review.fingerprint);
    assert.deepEqual(await h.cmd("pay.period.approve",approvalInput),approved.approval);
    const downloadLink = (await h.send(page,undefined,h.owner)).text.match(/href="([^"]+)">Download payroll CSV/)[1].replaceAll("&amp;","&");
    const file = await h.send(downloadLink,undefined,h.owner);
    assert.equal(file.status,200,file.text);
    assert.equal(file.headers.get("cache-control"),"no-store");
    assert.match(file.headers.get("content-type"),/^text\/csv/);
    assert.equal(file.headers.get("content-disposition"),`attachment; filename="strap-payroll-${from}-${to}.csv"`);
    const [columns,...data] = file.text.trimEnd().split("\r\n").map(line =>
      [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replaceAll('""','"')));
    const csvRows = data.map(row => Object.fromEntries(columns.map((column,i) => [column,row[i]])));
    assert.deepEqual(csvRows,approved.rows.map(row => ({
      workerId:row.workerId,classification:row.classification,teachingCompensationCents:String(row.teachingCompensationCents),
      approvedClockMinutes:String(row.approvedClockMinutes),periodFrom:from,periodThrough:to,timeZone:"America/New_York",currency:"USD",
    })));
    for (const excluded of [outside.shift.id,pending.shift.id,unapproved.shift.id,trainee.id])
      assert.ok(!file.text.includes(excluded));

    await h.cmd("clock.approve",{shiftId:pending.shift.id,revision:correction.revision,requestId:"approve-late-correction"});
    const revised = await preview();
    assert.equal(revised.changed,true);
    assert.equal(revised.rows.find(row => row.workerId === coach.id).approvedClockMinutes,168);
    assert.equal((await h.send(downloadLink,undefined,h.owner)).status,409);
    await h.cmd("pay.period.approve",approvalInput,h.owner,409);
    await h.cmd("pay.period.approve",{from,to,fingerprint:revised.fingerprint});
    assert.equal((await h.send(downloadLink,undefined,h.owner)).status,409);
    assert.equal((await h.send(download,undefined,h.owner)).status,200);
    const portable = (await h.send("/api/strap/exit.json",undefined,h.owner)).value;
    for (const kind of ["payrollWorker","payrollPeriodApproval"])
      assert.ok(portable.tables.st_records.some(row => row.kind === kind));
  }))
);
