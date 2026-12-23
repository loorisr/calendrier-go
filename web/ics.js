// Pure iCalendar helpers. Dates are 'YYYY-MM-DD' strings for all-day events
// (exclusive end) and Date objects otherwise.
import ICAL from 'ical.js'

const toJs = (t) => (t.isDate ? t.toString() : t.toJSDate())
const toIcal = (v, zone) =>
  typeof v === 'string'
    ? ICAL.Time.fromDateString(v)
    : ICAL.Time.fromJSDate(v, true).convertToZone(zone)

const vevents = (root) => root.getAllSubcomponents('vevent')
const masterOf = (root) => vevents(root).find((v) => !v.hasProperty('recurrence-id'))
const textOf = (vevent, name) => String(vevent.getFirstPropertyValue(name) ?? '')

// A shared or imported event can keep ical.js busy forever: one occurrence per
// second, a 30 February, a duration of a million years... Meter its inner loops
// so that expand() gives up instead of freezing the page.
const MAX_STEPS = 50_000 // hourly for 5 years, daily for 130
const MAX_OCCURRENCES = 2_000 // hourly on a six-week grid is about 1,000
let steps = Infinity

function meter(proto, name, cost) {
  const original = proto[name]
  proto[name] = function (...args) {
    steps -= cost.apply(this, args)
    if (!(steps >= 0)) throw new Error('Événement trop long à calculer.') // also catches NaN
    return original.apply(this, args)
  }
}
const months = (days) => Math.trunc(Math.abs(days) / 32) // 0 within a month, even on the 31st at 23:59
meter(ICAL.RecurIterator.prototype, 'check_contracting_rules', () => 1) // once per candidate date
meter(ICAL.RecurIterator.prototype, 'increment_monthday', months)
meter(ICAL.Time.prototype, 'adjust', function (d, h, m, s, t = this._time) {
  return months(t.day + d + (t.hour + h) / 24 + (t.minute + m) / 1440 + (t.second + s) / 86400)
})

// Every occurrence of the event that touches [from, to). Throws if there are too many.
export function expand(text, from, to) {
  steps = MAX_STEPS
  try {
    return occurrences(text, from, to)
  } finally {
    steps = Infinity
  }
}

function occurrences(text, from, to) {
  const root = new ICAL.Component(ICAL.parse(text))
  const out = []
  const add = (item, start, end, recurring) => {
    if (textOf(item.component, 'status') === 'CANCELLED') return
    const s = start.toJSDate()
    const e = end.toJSDate()
    if (s >= to || (e <= from && s < from)) return
    if (out.length === MAX_OCCURRENCES) throw new Error("Trop d'occurrences à afficher.")
    out.push({
      title: item.summary || '',
      location: item.location || '',
      description: item.description || '',
      start: toJs(start),
      end: toJs(end),
      allDay: start.isDate,
      recurring,
    })
  }

  const master = masterOf(root)
  const exceptions = vevents(root).filter((v) => v.hasProperty('recurrence-id'))
  for (const v of exceptions) {
    const e = new ICAL.Event(v)
    add(e, e.startDate, e.endDate, true)
  }
  if (!master) return out

  const event = new ICAL.Event(master)
  if (!event.isRecurring()) {
    add(event, event.startDate, event.endDate, false)
    return out
  }
  const it = event.iterator()
  for (let t = it.next(); t && t.toJSDate() < to; t = it.next()) {
    const moved = t.toString() in event.exceptions || t.convertToZone(ICAL.Timezone.utcTimezone).toString() in event.exceptions
    if (moved) continue
    const o = event.getOccurrenceDetails(t)
    add(o.item, o.startDate, o.endDate, true)
  }
  return out
}

// Values shared by the whole series, and whether its time can be changed safely.
export function master(text) {
  const root = new ICAL.Component(ICAL.parse(text))
  const v = masterOf(root) ?? vevents(root)[0]
  const rules = v.getAllProperties('rrule').map((p) => p.getFirstValue())
  return {
    title: textOf(v, 'summary'),
    location: textOf(v, 'location'),
    description: textOf(v, 'description'),
    timeEditable:
      vevents(root).length === 1 &&
      !v.hasProperty('rdate') &&
      !v.hasProperty('exdate') &&
      !rules.some((r) => r.parts.BYHOUR || r.parts.BYMINUTE),
  }
}

export function create({ uid, title, location, description, start, end }) {
  const root = new ICAL.Component('vcalendar')
  root.updatePropertyWithValue('version', '2.0')
  root.updatePropertyWithValue('prodid', '-//calendrier//FR')
  const v = new ICAL.Component('vevent')
  root.addSubcomponent(v)
  v.updatePropertyWithValue('uid', uid)
  const event = new ICAL.Event(v)
  event.startDate = toIcal(start, ICAL.Timezone.utcTimezone)
  event.endDate = toIcal(end, ICAL.Timezone.utcTimezone)
  setTexts([v], { title, location, description })
  touch(v)
  return root.toString() + '\r\n'
}

// Edits the original text so that alarms, attendees and vendor fields survive.
// Single event: { start, end }. Series: { shift, duration } in milliseconds.
export function update(text, { title, location, description, start, end, shift, duration }) {
  const root = new ICAL.Component(ICAL.parse(text))
  const v = masterOf(root) ?? vevents(root)[0]
  const event = new ICAL.Event(v)

  if (start !== undefined) {
    // An unknown TZID parses as floating time: fall back to UTC, always valid.
    const zone = (t) => (t.isDate || t.zone === ICAL.Timezone.localTimezone ? ICAL.Timezone.utcTimezone : t.zone)
    const [startZone, endZone] = [zone(event.startDate), zone(event.endDate)]
    event.startDate = toIcal(start, startZone)
    event.endDate = toIcal(end, endZone)
  }
  if (duration !== undefined) {
    const first = event.startDate
    const moved = first.clone()
    moved.adjust(0, 0, 0, shift / 1000)
    if (moved.day !== first.day) throw new Error("Ce changement d'heure décalerait la série d'un jour.")
    const last = moved.clone()
    last.adjust(0, 0, 0, duration / 1000)
    event.startDate = moved
    event.endDate = last
    for (const p of v.getAllProperties('rrule')) {
      const rule = p.getFirstValue()
      if (rule.until && !rule.until.isDate) {
        rule.until.adjust(0, 0, 0, shift / 1000)
        p.setValue(rule)
      }
    }
  }
  setTexts(vevents(root), { title, location, description })
  touch(v)
  return root.toString() + '\r\n'
}

// Exceptions follow the series unless they had their own value.
function setTexts(list, { title, location, description }) {
  for (const [name, value] of Object.entries({ summary: title, location, description })) {
    if (value === undefined) continue
    const before = textOf(list[0], name)
    for (const v of list.filter((v) => textOf(v, name) === before)) {
      if (value) v.updatePropertyWithValue(name, value)
      else v.removeAllProperties(name)
    }
  }
}

function touch(v) {
  const now = ICAL.Time.fromJSDate(new Date(), true)
  v.updatePropertyWithValue('dtstamp', now)
  v.updatePropertyWithValue('last-modified', now)
  v.updatePropertyWithValue('sequence', Number(v.getFirstPropertyValue('sequence') ?? -1) + 1)
}
