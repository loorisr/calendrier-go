import assert from 'node:assert/strict'
import { test } from 'node:test'
import { create, expand, master, update } from './ics.js'

const TZ = `BEGIN:VTIMEZONE
TZID:Europe/Paris
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
DTSTART:19700329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
TZNAME:CET
DTSTART:19701025T030000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE
`
const ics = (body, tz = TZ) =>
  `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:x\n${tz}${body}END:VCALENDAR\n`.replaceAll('\n', '\r\n')
const vevent = (lines) => `BEGIN:VEVENT\nUID:1\nDTSTAMP:20260101T000000Z\n${lines}\nEND:VEVENT\n`
const days = (a, b) => [new Date(a), new Date(b)]
const starts = (list) => list.map((o) => (o.allDay ? o.start : o.start.toISOString())).sort()

const weekly = vevent('SUMMARY:Sport\nDTSTART;TZID=Europe/Paris:20260316T180000\nDTEND;TZID=Europe/Paris:20260316T190000\nRRULE:FREQ=WEEKLY;UNTIL=20260406T160000Z')

test('a series keeps its local time across DST', () => {
  const got = expand(ics(weekly), ...days('2026-03-01', '2026-05-01'))
  assert.deepEqual(starts(got), [
    '2026-03-16T17:00:00.000Z', '2026-03-23T17:00:00.000Z', '2026-03-30T16:00:00.000Z', '2026-04-06T16:00:00.000Z',
  ])
})

test('moved, cancelled and excluded occurrences', () => {
  const series = weekly.replace('RRULE', 'EXDATE;TZID=Europe/Paris:20260406T180000\nRRULE')
  const moved = vevent('SUMMARY:Sport (décalé)\nRECURRENCE-ID;TZID=Europe/Paris:20260323T180000\nDTSTART;TZID=Europe/Paris:20260324T200000\nDTEND;TZID=Europe/Paris:20260324T210000')
  const cancelled = vevent('SUMMARY:Sport\nSTATUS:CANCELLED\nRECURRENCE-ID:20260330T160000Z\nDTSTART:20260330T160000Z\nDTEND:20260330T170000Z')
  const text = ics(series + moved + cancelled)
  assert.deepEqual(starts(expand(text, ...days('2026-03-01', '2026-05-01'))), ['2026-03-16T17:00:00.000Z', '2026-03-24T19:00:00.000Z'])
  assert.deepEqual(starts(expand(text, ...days('2026-03-24', '2026-03-25'))), ['2026-03-24T19:00:00.000Z'])
  assert.equal(master(text).timeEditable, false)
  const renamed = expand(update(text, { title: 'Yoga' }), ...days('2026-03-01', '2026-05-01'))
  assert.deepEqual(renamed.map((o) => o.title).sort(), ['Sport (décalé)', 'Yoga'])
})

test('all-day events have an exclusive end', () => {
  const text = create({ uid: 'u', title: 'Congés', location: '', description: '', start: '2026-07-01', end: '2026-07-04' })
  assert.match(text, /DTSTART;VALUE=DATE:20260701\r\n/)
  assert.match(text, /DTEND;VALUE=DATE:20260704\r\n/)
  assert.doesNotMatch(text, /LOCATION/)
  const [o] = expand(text, ...days('2026-06-28', '2026-08-01'))
  assert.deepEqual([o.start, o.end, o.allDay], ['2026-07-01', '2026-07-04', true])
})

test('special characters survive a round trip', () => {
  const title = 'A; b, c\\n\nligne 2 é 🎉'
  const text = create({ uid: 'u', title, location: 'x', description: title.repeat(9), start: new Date('2026-07-01T10:00Z'), end: new Date('2026-07-01T11:00Z') })
  const [o] = expand(text, ...days('2026-07-01', '2026-07-02'))
  assert.equal(o.title, title)
  assert.equal(o.description, title.repeat(9))
})

test('an edit keeps the time zone, alarms and unknown fields', () => {
  const text = ics(vevent('SUMMARY:Avant\nX-APPLE-TRAVEL:1\nATTENDEE;CN=Bob:mailto:bob@example.org\nDTSTART;TZID=Europe/Paris:20260701T100000\nDURATION:PT1H\nBEGIN:VALARM\nACTION:DISPLAY\nTRIGGER:-PT15M\nEND:VALARM'))
  const out = update(text, { title: 'Après', start: new Date('2026-12-01T09:00Z'), end: new Date('2026-12-01T10:30Z') })
  for (const s of ['SUMMARY:Après', 'X-APPLE-TRAVEL:1', 'ATTENDEE;CN=Bob:mailto:bob@example.org', 'TRIGGER:-PT15M', 'BEGIN:VTIMEZONE',
    'DTSTART;TZID=Europe/Paris:20261201T100000', 'DTEND;TZID=Europe/Paris:20261201T113000', 'SEQUENCE:0'])
    assert.ok(out.includes(s + '\r\n'), `${s}\n${out}`)
  assert.ok(!out.includes('DURATION'))
})

test('switching between timed and all-day', () => {
  const timed = ics(vevent('SUMMARY:x\nDTSTART;TZID=Europe/Paris:20260701T100000\nDTEND;TZID=Europe/Paris:20260701T110000'))
  const allDay = update(timed, { start: '2026-07-01', end: '2026-07-02' })
  assert.match(allDay, /DTSTART;VALUE=DATE:20260701\r\n/)
  const back = update(allDay, { start: new Date('2026-07-01T08:00Z'), end: new Date('2026-07-01T09:00Z') })
  assert.match(back, /DTSTART:20260701T080000Z\r\n/)
})

test('changing the time of a series keeps every occurrence', () => {
  const out = update(ics(weekly), { shift: 3600e3, duration: 7200e3 })
  const got = expand(out, ...days('2026-03-01', '2026-05-01'))
  assert.equal(got.length, 4)
  assert.equal(starts(got)[3], '2026-04-06T17:00:00.000Z')
  assert.equal(got[0].end - got[0].start, 7200e3)
  assert.throws(() => update(ics(weekly), { shift: 7 * 3600e3, duration: 3600e3 }))
})

test('hostile events are given up on instead of freezing the page', () => {
  const at = 'DTSTART:20261201T000000Z'
  const hour = 'DURATION:PT1H'
  const zone = (rule) => `BEGIN:VTIMEZONE\nTZID:T\nBEGIN:STANDARD\nTZOFFSETFROM:+0100\nTZOFFSETTO:+0200\nDTSTART:19700101T000000\nRRULE:${rule}\nEND:STANDARD\nEND:VTIMEZONE\n`
  const never = 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'
  const hostile = [
    ...['FREQ=SECONDLY', 'FREQ=MINUTELY;COUNT=40000', never, 'FREQ=DAILY;INTERVAL=999999999999', 'FREQ=WEEKLY;INTERVAL=999999999999']
      .map((rule) => ics(vevent(`${at}\n${hour}\nRRULE:${rule}`))),
    ics(vevent('DTSTART:19700101T000000Z\nDURATION:PT1S\nRRULE:FREQ=SECONDLY')),
    ics(vevent('DTSTART:19700101T000000Z\nDTEND:99991231T000000Z\nRRULE:FREQ=DAILY')),
    ics(vevent(`${at}\nDURATION:P999999999999D`)),
    ics(vevent(`${at}\n${hour}\nRRULE:FREQ=DAILY;COUNT=2`) + vevent(`RECURRENCE-ID:20261202T000000Z\n${at}\nDURATION:PT999999999999999S`)),
    ...['FREQ=SECONDLY', never].map((rule) => ics(vevent(`DTSTART;TZID=T:20261201T000000\n${hour}`), zone(rule))),
  ]
  for (const text of hostile) assert.throws(() => expand(text, ...days('2026-11-30', '2027-01-11')), /Trop d'occurrences|trop long/, text)
})

test('long-running but reasonable series are still shown', () => {
  const count = (start, rule) => expand(ics(vevent(`${start}\nDURATION:PT1H\nRRULE:${rule}`)), ...days('2026-11-30', '2027-01-11')).length
  assert.equal(count('DTSTART:19300101T100000Z', 'FREQ=DAILY'), 42)
  assert.equal(count('DTSTART;TZID=Europe/Paris:19700105T100000', 'FREQ=WEEKLY'), 6)
  assert.equal(count('DTSTART:20220101T000000Z', 'FREQ=HOURLY'), 42 * 24)
  assert.equal(count('DTSTART:20000101T080000Z', 'FREQ=DAILY;BYHOUR=8,12,20'), 42 * 3)
})
