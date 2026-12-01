import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { chromium } from '@playwright/test';

export async function guestsBrowser(h, {host,guest,packId,classId}) {
  const browser = await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});
  await mkdir(process.env.STRAP_PROOF_DIR,{recursive:true});
  try {
    for (const width of [1440,390]) {
      for (const [role,cookie] of [['owner',h.owner],['host',host.cookie],['guest',guest.cookie]]) {
        const context = await browser.newContext({viewport:{width,height:1000}});
        try {
          await context.route(h.origin+'/**',async route=>{
            const path = new URL(route.request().url()).pathname;
            if (!path.includes('..') && /\.(css|svg|woff2|png|ico)$/.test(path)) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType:{'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.ico':'image/x-icon'}[extname(path)]});
            return route.continue();
          });
          const index=cookie.indexOf('='); await context.addCookies([{name:cookie.slice(0,index),value:cookie.slice(index+1),url:h.origin}]);
          const page=await context.newPage(); await page.goto(h.origin+'/app/packs#guests');
          await page.locator('#guests').getByRole('heading',{name:'Guest passes',exact:true}).waitFor();
          if (role==='owner') {
            const lead=(await h.state()).pipeline.leads.find(l=>l.personId===guest.id);
            await page.goto(h.origin+'/app/leads?lead='+encodeURIComponent(lead.id)+'#lead');
            const leadPanel=page.locator('#lead');
            assert.match(await leadPanel.innerText(),new RegExp('Guest referrer: '+host.name));
            await leadPanel.scrollIntoViewIfNeeded();
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
            await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`SCHED-012-guest-lead-${width}.png`),fullPage:false});
            await page.goto(h.origin+'/app/packs#guests');
            const form=page.locator('form[action*="name=pack.prepare"]');
            await form.getByText('Guest-pass allowance',{exact:true}).click();
            await form.locator('select[name=personId]').selectOption(host.id);
            await form.getByLabel('Price',{exact:true}).fill('99.00');
            await form.getByLabel('Guest passes per period (blank = none)',{exact:true}).fill('2');
            await form.locator('select[name=guestPeriod]').selectOption('month');
            await form.locator('select[name=guestExcess]').selectOption('charge');
            await form.getByLabel('Guest drop-in price',{exact:true}).fill('25.00');
            await form.scrollIntoViewIfNeeded();
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
            await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-010-policy-${width}.png`),fullPage:false});
            await form.getByRole('button',{name:'Prepare pack',exact:true}).click();
            const draft=(await h.state()).drafts.filter(d=>d.type==='pack'&&d.personId===host.id&&d.amountCents===9900&&d.status==='draft').at(-1);
            assert.equal(draft.guestTerms.passes,2); assert.equal(draft.guestTerms.priceCents,2500);
            const review=page.locator('#draft-'+draft.id); await review.scrollIntoViewIfNeeded();
            assert.match(await review.innerText(),/2 per month/);
            await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-010-review-${width}.png`),fullPage:false});
            await review.getByRole('button',{name:'Approve this exact pack',exact:true}).click();
            assert.equal((await h.state()).packs.find(p=>p.draftId===draft.id).guestTerms.priceCents,2500);
            const seat=(await h.state()).guests.bookings.find(b=>b.sponsorId===host.id && b.status==='booked' && b.cancelEffect);
            assert.ok(seat,'staff has a guest seat to manage');
            const cancel=page.locator(`#guests form[action*="name=booking.cancel"]:has(input[name="id"][value="${seat.id}"])`);
            assert.equal(await cancel.locator('select[name="cancelReason"]').inputValue(),'');
            assert.equal(await cancel.locator('select[name="mode"]').inputValue(),'');
            assert.equal(await cancel.evaluate(f=>f.checkValidity()),false);
            const comment=width===1440 ? 'Guest called the desk about a migraine' : 'Guest requested an early cancellation after the room changed';
            const timing=width===390 && seat.cancelEffect.waivable ? 'early' : seat.cancelEffect.timing;
            await cancel.locator('select[name=cancelReason]').selectOption('Sick');
            await cancel.getByLabel('Cancellation comment',{exact:true}).fill(comment);
            await cancel.locator('select[name=mode]').selectOption(timing);
            assert.equal(await cancel.evaluate(f=>f.checkValidity()),true);
            await cancel.scrollIntoViewIfNeeded();
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
            await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-010-staff-cancel-${width}.png`),fullPage:false});
            await cancel.getByRole('button',{name:'Cancel guest seat',exact:true}).click();
            const after=await h.state(), cancelled=after.bookings.find(b=>b.id===seat.id);
            assert.deepEqual([cancelled.status,cancelled.cancellation],['cancelled',timing]);
            const action=after.bookingActions.find(a=>a.bookingId===seat.id && a.action==='cancel' && a.id===cancelled.cancellationId);
            assert.equal(action.reason,'Sick','the configured cancellation reason stays distinct from the entered comment');
            assert.ok(JSON.stringify(action).includes(comment),'the staff comment is retained in audit');
            assert.equal(action.actorRole,'owner');
            // Restore through the same public staff door so both widths exercise the complete journey.
            await h.cmd('booking.restore',{id:seat.id,reason:'Browser journey restores the guest seat',channel:'desk'});
            await page.reload();
          }
          if (role==='host') {
            await page.locator('#guests').getByText('Book a guest',{exact:true}).click();
            const prepare=page.locator('form[action*="name=guest.preview"]').filter({has:page.locator('select[name=guestId]')});
            await prepare.locator('select[name=packId]').selectOption(packId);
            await prepare.locator('select[name=guestId]').selectOption(guest.id);
            await prepare.locator('select[name=classId]').selectOption(classId);
            assert.equal(await prepare.evaluate(f=>f.checkValidity()),true);
            await prepare.getByRole('button',{name:'Preview guest booking',exact:true}).click();
            const draft=(await h.state(host.cookie)).guests.drafts.filter(d=>d.status==='preview'&&d.personId===guest.id&&d.classId===classId).at(-1);
            assert.equal(draft.amountCents,2500);
            const review=page.locator('#guests article').filter({has:page.locator(`input[value="${draft.id}"]`)});
            assert.match(await review.innerText(),/Late cancellation or a late move adds \$[0-9,.]+ to the host’s studio balance/);
            assert.match(await review.innerText(),/A no-show adds \$[0-9,.]+ to the host’s studio balance/);
            const confirm=page.locator(`form[action*="name=guest.book"]:has(input[value="${draft.id}"])`);
            await confirm.getByRole('checkbox').check(); await confirm.scrollIntoViewIfNeeded();
            await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-010-confirm-${width}.png`),fullPage:false});
            await confirm.getByRole('button',{name:'Confirm guest booking',exact:true}).click();
            const booked=(await h.state(host.cookie)).guests.drafts.find(d=>d.id===draft.id).bookingId;
            await page.locator(`form[action*="name=booking.cancel"]:has(input[value="${booked}"]) button`).click();
            const end=await h.state(); assert.equal(end.bookings.find(b=>b.id===booked).status,'cancelled');
            assert.equal(end.charges.filter(c=>c.bookingId===booked).reduce((n,c)=>n+c.amountCents,0),0);
            const allowance=page.locator('#guests details').filter({hasText:'guest passes left in the current paid allowance'}).first(); await allowance.locator('summary').first().click();
            const ledger=page.locator('#guests').getByText('Guest-pass ledger',{exact:true}); await ledger.click();
            assert.match(await page.locator('#guests').innerText(),/One|reserve|transfer|return/);
          }
          if (role==='guest') { await page.getByText('Allow a host or payer relationship',{exact:true}).click(); await page.getByLabel('Host’s studio email',{exact:true}).fill(host.email); await page.getByRole('checkbox',{name:'I explicitly authorize this host.',exact:true}).check(); await page.getByRole('button',{name:'Save guest permission',exact:true}).click(); await page.getByText('Allow a host or payer relationship',{exact:true}).click(); }
          await page.locator('#guests').scrollIntoViewIfNeeded();
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          await page.screenshot({path:join(process.env.STRAP_PROOF_DIR,`PLAN-010-${role}-${width}.png`),fullPage:false});
        } finally { await context.close(); }
      }
    }
  } finally { await browser.close(); }
}

export async function namedGuestBrowser(h,{host,desk,packId,classId}) {
  const proof = process.env.STRAP_RIGHTS_PROOF_DIR ?? process.env.STRAP_PROOF_DIR;
  await mkdir(proof,{recursive:true});
  const browser = await chromium.launch({headless:true,executablePath:process.env.STRAP_CHROMIUM_PATH,args:['--no-sandbox']});
  try {
    const context = await browser.newContext({viewport:{width:390,height:850}});
    const login = async cookie => {
      await context.clearCookies();
      const split = cookie.indexOf('=');
      await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}]);
    };
    await context.route(h.origin+'/**',async route=>{
      const path = new URL(route.request().url()).pathname;
      const contentType = {'.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.js':'text/javascript'}[extname(path)];
      if (!path.includes('..') && contentType) return route.fulfill({body:await readFile(join(process.cwd(),'public',path)),contentType});
      return route.continue();
    });
    const page = await context.newPage();
    const guestName = 'Morgan Guest';
    await login(host.cookie);
    await page.goto(h.origin+'/app/packs#guests');
    const memberPanel = page.locator('#guests');
    await memberPanel.getByText('Book a guest without an account',{exact:true}).click();
    await memberPanel.getByLabel('Guest’s full name',{exact:true}).waitFor();
    await login(desk.cookie);
    const deskPage = h.origin+'/app/people?person='+host.id+'#staff-guest-bookings';
    await page.goto(deskPage);
    const panel = page.locator('#staff-guest-bookings');
    await panel.getByText('Book a guest without an account',{exact:true}).click();
    await panel.getByLabel('Guest’s full name',{exact:true}).fill(guestName);
    await panel.getByLabel('Guest’s email',{exact:true}).fill('morgan-guest@studio.example');
    await panel.locator('[name=packId]').selectOption(packId);
    await panel.locator('[name=classId]').selectOption(classId);
    await panel.getByRole('button',{name:'Preview guest-pass booking',exact:true}).click();
    const preview = panel.getByRole('article').filter({hasText:guestName});
    await preview.getByRole('checkbox').check();
    await preview.getByRole('button',{name:'Confirm guest booking',exact:true}).click();
    const seat = panel.getByRole('article').filter({hasText:guestName});
    await seat.getByText('Waiver required',{exact:true}).waitFor();
    assert.equal(await seat.getByRole('button',{name:'Check in guest'}).count(),0);
    await seat.getByRole('button',{name:'Get guest waiver link',exact:true}).click();
    const href = await page.getByRole('link',{name:'Guest waiver link',exact:true}).getAttribute('href');
    assert.equal(new URL(href).origin,h.origin);
    await context.clearCookies();
    await page.goto(href);
    await page.getByLabel('Your full name',{exact:true}).fill(guestName);
    for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByRole('button',{name:'Sign guest waiver',exact:true}).click();
    await page.getByRole('heading',{name:'Guest waiver signed',exact:true}).waitFor();
    await login(desk.cookie);
    await page.goto(deskPage);
    await seat.getByRole('button',{name:'Check in guest',exact:true}).click();
    await seat.getByText('Checked in',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({path:join(proof,'SCHED-012-staff-guest-390.png'),fullPage:false});
  } finally { await browser.close(); }
}
