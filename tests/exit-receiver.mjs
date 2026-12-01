import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

// An independent RFC 4180 reader; it knows nothing about the app's exporter.
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++ } else quoted = !quoted }
    else if (c === ',' && !quoted) { row.push(cell); cell = '' }
    else if (c === '\r' && text[i + 1] === '\n' && !quoted) { row.push(cell); rows.push(row); row = []; cell = ''; i++ }
    else cell += c
  }
  assert.equal(quoted, false)
  assert.equal(cell, '')
  return rows
}

export function reconstructExit(bundle, expectedCsvs, tax, sharedCourse, courseMakeup) {
  const receiver = new DatabaseSync(':memory:')
  try {
    for (const table of bundle.manifest.schema) {
      const [columns, ...cells] = parseCsv(bundle.csv[table.name + '.csv'])
      assert.deepEqual(columns, table.columns)
      const rows = cells.map(values => Object.fromEntries(columns.map((column, i) => [column, JSON.parse(values[i])])))
      assert.deepEqual(rows, bundle.tables[table.name], table.name + ' CSV and JSON reconstruct the same values')
      assert.equal(rows.length, table.rows)
      receiver.exec(`CREATE TABLE "${table.name}" (${columns.map(c => `"${c}"`).join(',')})`)
      const put = receiver.prepare(`INSERT INTO "${table.name}" VALUES (${columns.map(() => '?').join(',')})`)
      for (const row of rows) put.run(...columns.map(column => {
        const value = row[column]
        return value && typeof value === 'object' && value.encoding === 'hex' ? (value.storageType === 'text' ? Buffer.from(value.hex, 'hex').toString() : Buffer.from(value.hex, 'hex')) : value
      }))
      assert.equal(receiver.prepare(`SELECT count(*) AS n FROM "${table.name}"`).get().n, rows.length)
    }
    const people = new Map(bundle.tables.st_people.map(p => [p.id, p]))
    const records = bundle.tables.st_records.map(r => JSON.parse(r.data)), byId = new Map(records.map(r => [r.id, r]))
    for (const record of records) {
      for (const key of ['personId','otherPersonId','instructorId']) if (record[key]) assert.ok(people.has(record[key]), key + ' resolves')
      for (const key of ['classId','packId','bookingId','draftId','waiverId','seriesId','seriesChangeId','closureId','introSaleId','introOfferId','offerId','previewId']) if (record[key]) assert.ok(byId.has(record[key]), key + ' resolves')
      for (const key of ['classIds','closureIds']) for (const id of record[key] ?? []) assert.ok(byId.has(id),key + ' resolves')
    }
    const courseRows=records.filter(record=>record.courseEnrollmentId===sharedCourse.id);
    assert.deepEqual(courseRows.filter(record=>bundle.tables.st_records.find(row=>row.id===record.id).kind==='charge').map(record=>record.amountCents).sort((a,b)=>a-b),[-3000,4000],'shared course keeps original tuition and withdrawal credit');
    assert.deepEqual(courseRows.filter(record=>bundle.tables.st_records.find(row=>row.id===record.id).kind==='payment').map(record=>record.amountCents),[1000],'shared course keeps the received deposit');
    assert.deepEqual(byId.get(sharedCourse.id),sharedCourse,'the independent receiver reconstructs exact shared course evidence');
    const enrollment=byId.get(courseMakeup.source.id);
    const originalCourse=byId.get(enrollment.courseId);
    const makeupRows=bundle.tables.st_records.filter(row=>row.id===enrollment.id || row.id===originalCourse.id || JSON.parse(row.data).courseEnrollmentId===enrollment.id);
    const readRecord=receiver.prepare('SELECT id,kind,data,version FROM st_records WHERE id=?');
    for (const exported of makeupRows) assert.deepEqual({...readRecord.get(exported.id)},exported,'the receiving database retains every field');
    const {absence,booking,report,source}=courseMakeup;
    const credit=byId.get(absence.creditId);
    assert.ok(originalCourse.sessions.some(session=>session.id===source.sessionId));
    assert.deepEqual(byId.get(absence.id),absence);
    assert.deepEqual(byId.get(booking.id),booking);
    assert.deepEqual([byId.get(report.previewId).absenceId,enrollment.attendance[0].absenceId,credit.absenceId,credit.sessionId,credit.bookingId,credit.expiresAt],
      [absence.id,absence.id,absence.id,source.sessionId,booking.id,absence.expiresAt]);
    assert.deepEqual(makeupRows.filter(row=>row.kind==='charge').map(row=>JSON.parse(row.data).amountCents),[3000]);
    assert.deepEqual(makeupRows.filter(row=>row.kind==='payment').map(row=>JSON.parse(row.data).amountCents),[1000]);
    assert.deepEqual(makeupRows.filter(row=>row.kind==='makeupCredit').map(row=>row.id),[courseMakeup.absence.creditId]);
    const originalRecords=records.filter(record=>record.courseEnrollmentId!==sharedCourse.id && record.courseEnrollmentId!==courseMakeup.source.id
      && (!tax || record.personId!==tax.seed.member.id && record.packId!==tax.seed.serviceCharge.packId));
    const allMoney=kind=>records.filter(record=>bundle.tables.st_records.find(row=>row.id===record.id).kind===kind).reduce((sum,record)=>sum+record.amountCents,0);
    if(tax) {
      assert.equal(allMoney('charge'),23100,'original charges plus net taxed-sale and course tuition reconstruct');
      assert.equal(allMoney('payment'),9200,'original receipts plus net retail and tax tenders and both course deposits reconstruct');
      assert.equal(records.filter(record=>bundle.tables.st_records.find(row=>row.id===record.id).kind==='packCreditEvent').reduce((sum,record)=>sum+record.credits,0),6,'all original credits plus the separately purchased class remain');
      assert.equal(records.filter(record=>bundle.tables.st_records.find(row=>row.id===record.id).kind==='pack').reduce((sum,record)=>sum+record.remaining,0),6,'all reconstructed pack balances equal the complete credit ledger');
    }
    const money = kind => originalRecords.filter(r => bundle.tables.st_records.find(row => row.id === r.id).kind === kind).reduce((sum, r) => sum + r.amountCents, 0)
    assert.equal(money('charge'), 13900);
    assert.equal(originalRecords.filter(r=>bundle.tables.st_records.find(row=>row.id===r.id).kind==='charge'&&!r.introSaleId).reduce((sum,r)=>sum+r.amountCents,0),10000,'original pack charge remains intact');
    assert.equal(originalRecords.filter(r=>bundle.tables.st_records.find(row=>row.id===r.id).kind==='charge'&&r.introSaleId).reduce((sum,r)=>sum+r.amountCents,0),3900,'one intro charge reconstructs'); assert.equal(money('payment'), 5000)
    const creditHistory = originalRecords.filter(r => bundle.tables.st_records.find(row => row.id === r.id).kind === 'packCreditEvent').reduce((sum,r) => sum+r.credits,0)
    assert.equal(creditHistory,5,'five original credits plus two intro visits less the ordinary and recurring reservations')
    assert.equal(originalRecords.filter(r => bundle.tables.st_records.find(row => row.id === r.id).kind === 'pack').reduce((sum,r) => sum+r.remaining,0),creditHistory)
    assert.ok(records.some(r => r.text === 'Studio waiver, "current"\nKeep your own limits.'))
    assert.ok(records.some(r => r.waiverId && byId.get(r.waiverId).text.includes('Keep your own limits.')))
    // Multiple source imports have independent originals; verify each expected file without relying on random job ordering.
    for(const expectedCsv of expectedCsvs) {
      const expectedHash=createHash('sha256').update(expectedCsv).digest('hex')
      const original = bundle.tables.ik_originals.find(o => o.name.endsWith('.csv') && o.sha256===expectedHash)
      assert.ok(original, 'source original has retained file metadata')
      const version = bundle.tables.ik_original_sets.find(s => s.job_id === original.job_id).version
      const chunks = bundle.tables.ik_d1_original_chunks.filter(c => c.job_id === original.job_id && c.kind === original.kind && c.original_key === original.original_key).sort((a,b) => a.ordinal - b.ordinal)
      const bytes = chunks.length ? (version === 3 ? Buffer.from(chunks.map(c => Buffer.from(c.bytes.hex, 'hex').toString()).join(''), 'base64') : Buffer.concat(chunks.map(c => Buffer.from(c.bytes.hex, 'hex')))) : Buffer.from(original.bytes.hex, 'hex')
      assert.equal(bytes.toString(), expectedCsv)
      assert.equal(bytes.length, original.size)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), original.sha256)
    }
    assert.ok(bundle.tables.ik_provenance.every(p => people.has(p.target_id)))
    assert.equal(bundle.manifest.documents.signedWaivers.status, 'not_implemented')
    assert.deepEqual(bundle.manifest.documents.media.files, [])
    assert.deepEqual(bundle.manifest.providers.connections, [])
  } finally { receiver.close() }
}
