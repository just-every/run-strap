import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { test } from 'node:test'
import { run } from './harness.mjs'
import { privacyDecision, verifiedPrivacyRequest } from './privacy-journey.mjs'

const inbox = '/app/inbox'
const thread = member => `${inbox}?person=${member.id}`
const scoped = (member, input = {}) => ({personId:member.id,channel:'inbox',requestId:randomUUID(),...input})

async function browserPage(browser, h, cookie) {
  const context = await browser.newContext({viewport:{width:390,height:900}})
  await context.route(h.origin+'/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/rer-theme.css' || path.startsWith('/brand/app/') && path.endsWith('.css')) {
      return route.fulfill({body:await readFile('public'+path),contentType:'text/css'})
    }
    return route.continue()
  })
  const [name,value] = cookie.split('=')
  await context.addCookies([{name,value,url:h.origin}])
  return context.newPage()
}

test('MSG-001: the shared inbox scopes, assigns and attributes in-app messages', async () => run(async h => {
  await h.confirmSetup(h.owner)
  const member = await h.person('InboxMember'), outside = await h.person('InboxOutside')
  const desk = await h.person('InboxDesk'), otherDesk = await h.person('InboxOtherDesk')
  const scope = (person, memberIds) => h.cmd('staff.access.grant',{personId:person.id,role:'front-desk',enabled:true,
    rights:{'member-record':{enabled:true,scopes:[{doors:['all'],memberIds,locationIds:['studio']}]}}})
  await scope(desk,[member.id]); await scope(otherDesk,[outside.id])
  assert.equal((await h.send(inbox,undefined,desk.cookie)).headers.get('x-strap-refusal'),'mfa_enrollment_required')
  await h.enroll(desk.cookie)
  await h.cmd('member.note.add',{personId:member.id,text:'Restricted check-in note',alert:true})
  await h.cmd('member.message.send',{text:'Outside conversation body',requestId:randomUUID()},outside.cookie)
  assert.equal((await h.send(inbox,undefined,member.cookie)).status,403)
  assert.equal((await h.send(thread(outside),undefined,desk.cookie)).status,404)

  const browser = await chromium.launch()
  let replyInput
  try {
    const memberPage = await browserPage(browser,h,member.cookie)
    await memberPage.goto(h.origin+'/app/profile#conversation')
    const conversation = memberPage.locator('#conversation')
    await conversation.getByLabel('Reply to studio').fill('Can I join the Thursday class?')
    await conversation.getByRole('button',{name:'Send reply'}).click()
    await expect(conversation.getByText('Can I join the Thursday class?',{exact:true})).toBeVisible()

    const deskPage = await browserPage(browser,h,desk.cookie)
    await deskPage.goto(h.origin+'/app/people')
    await deskPage.getByText('Menu',{exact:true}).click()
    await deskPage.getByRole('link',{name:'Inbox',exact:true}).click()
    const row = deskPage.getByRole('row').filter({hasText:member.name})
    await expect(row.getByText('Unread',{exact:true})).toBeVisible()
    await expect(deskPage.getByText(outside.name,{exact:true})).toHaveCount(0)
    await row.getByRole('link',{name:member.name}).click()
    await expect(deskPage.getByText('Can I join the Thursday class?',{exact:true})).toBeVisible()
    await expect(deskPage.getByText('Restricted check-in note',{exact:true})).toHaveCount(0)
    await expect(deskPage.getByLabel('Assigned to').locator('option',{hasText:otherDesk.name})).toHaveCount(0)
    await deskPage.getByLabel('Assigned to').selectOption(desk.id)
    await deskPage.getByRole('button',{name:'Save assignment'}).click()
    await expect(deskPage.getByRole('status')).toHaveText('Assignment saved.')
    const ownerInbox = await h.send(inbox,undefined,h.owner)
    assert.match(ownerInbox.text,new RegExp(desk.name))
    assert.match(ownerInbox.text,new RegExp(outside.name))
    assert.doesNotMatch((await h.send(thread(member),undefined,h.owner)).text,/Restricted check-in note/)

    const replyForm = deskPage.locator('form').filter({has:deskPage.getByLabel('Reply to member')})
    await replyForm.getByLabel('Reply to member').fill('Yes. There is space in Thursday’s class.')
    replyInput = await replyForm.evaluate(form => Object.fromEntries(new FormData(form)))
    await replyForm.getByRole('button',{name:'Send reply'}).click()
    await expect(deskPage.getByRole('status')).toHaveText('Reply sent in Strap.')
    await expect(deskPage.getByText('Read',{exact:true})).toBeVisible()
    assert.equal(await deskPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true)

    await memberPage.reload()
    const reply = conversation.getByRole('article').filter({hasText:replyInput.text})
    await expect(reply).toBeVisible()
    await expect(reply.getByRole('heading',{name:desk.name,exact:true})).toBeVisible()
    await expect(conversation.getByText('Restricted check-in note',{exact:true})).toHaveCount(0)
    await expect(conversation.getByText('Outside conversation body',{exact:true})).toHaveCount(0)
  } finally { await browser.close() }

  const replyAudit = (await h.state()).staffActions.filter(a => a.requestId === replyInput.requestId)
  assert.equal(replyAudit.length,1)
  assert.deepEqual([replyAudit[0].personId,replyAudit[0].actorId,replyAudit[0].right,replyAudit[0].channel],
    [member.id,(await h.state(desk.cookie)).actor.id,'member-record','inbox'])
  assert.equal(replyAudit[0].after.text,replyInput.text)
  assert.equal((await h.cmd('member.message.send.staff',replyInput,desk.cookie)).id,replyAudit[0].after.id)
  assert.equal((await h.state(member.cookie)).memberMessages.filter(m => m.id === replyAudit[0].after.id).length,1)

  const newer = await h.cmd('member.message.send',{text:'Should I bring a mat?',requestId:randomUUID()},member.cookie)
  await h.cmd('member.inbox.read',scoped(member,{readThroughMessageId:replyInput.readThroughMessageId}),desk.cookie,409)
  await h.cmd('member.message.send.staff',scoped(member,{text:'The class starts at noon.',readThroughMessageId:replyInput.readThroughMessageId}),desk.cookie)
  assert.match((await h.send(thread(member),undefined,desk.cookie)).text,/>Unread<\/span>/)
  await h.cmd('member.inbox.read',scoped(member,{readThroughMessageId:newer.id}),desk.cookie)
  assert.match((await h.send(thread(member),undefined,h.owner)).text,/>Read<\/span>/)

  await h.cmd('member.inbox.assign',scoped(member,{assigneePersonId:otherDesk.id}),h.owner,403)
  await h.cmd('member.inbox.assign',scoped(outside,{assigneePersonId:desk.id}),desk.cookie,403)
  await h.cmd('member.inbox.assign',scoped(member,{assigneePersonId:desk.id}),member.cookie,403)
  await scope(desk,[outside.id])
  assert.equal((await h.send(thread(member),undefined,desk.cookie)).status,404)
  await h.cmd('member.message.send.staff',replyInput,desk.cookie,403)
  assert.match((await h.send(inbox,undefined,h.owner)).text,/>Unassigned<\/td>/)

  const erase = async subject => {
    const request = await verifiedPrivacyRequest(h,subject,'erasure',subject.id)
    const review = await h.cmd('privacy.erase.prepare',{id:request.id,...privacyDecision})
    await h.cmd('privacy.erase.confirm',{id:review.id,confirm:true})
  }
  await erase(desk)
  const retained = (await h.send(thread(member),undefined,h.owner)).text
  assert.ok(retained.includes(replyInput.text) && retained.includes('>Read</span>'))
  assert.doesNotMatch(retained,new RegExp(desk.name))
  await erase(member)
  assert.equal((await h.send(thread(member),undefined,h.owner)).status,404)
  assert.match((await h.send(thread(outside),undefined,h.owner)).text,/Outside conversation body/)
}))
