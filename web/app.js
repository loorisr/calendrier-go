import 'temporal-polyfill/global'
import { Calendar } from 'fullcalendar'
import dayGrid from 'fullcalendar/daygrid'
import interaction from 'fullcalendar/interaction'
import list from 'fullcalendar/list'
import fr from 'fullcalendar/locales/fr'
import theme from 'fullcalendar/themes/breezy'
import timeGrid from 'fullcalendar/timegrid'
import { listCalendars, put, queryEvents, remove } from './dav.js'
import { create, expand, master, update } from './ics.js'

const $ = (s, root = document) => root.querySelector(s)
const COLORS = ['#3b82f6', '#e5484d', '#30a46c', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899']
const VIEWS = {
  desktop: { month: 'dayGridMonth', week: 'timeGridWeek', list: 'listMonth' },
  mobile: { month: 'listDay', week: 'timeGridThreeDay', list: 'listMonth' },
}
const mobile = matchMedia('(max-width: 760px)')
const hidden = new Set(JSON.parse(localStorage.getItem('hidden') ?? '[]'))

let calendars = []
let calendar
let view = localStorage.getItem('view') in VIEWS.desktop ? localStorage.getItem('view') : 'month'
let miniMonth = new Date()
let selected = new Date()
let current // occurrence shown in the card or the editor
let loadedAt = 0

/* ---------- dates ---------- */
const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const day = (s) => new Date(s + 'T00:00')
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const asDate = (v) => (typeof v === 'string' ? day(v) : v)
const fmt = (options) => new Intl.DateTimeFormat('fr', options)
const longDay = fmt({ weekday: 'long', day: 'numeric', month: 'long' })
const monthYear = fmt({ month: 'long', year: 'numeric' })
const shortMonth = fmt({ month: 'short', year: 'numeric' })
const time = fmt({ hour: '2-digit', minute: '2-digit' })

function whenText({ start, end, allDay }) {
  if (allDay) {
    const last = addDays(day(end), -1)
    return last <= day(start) ? longDay.format(day(start)) : longDay.formatRange(day(start), last)
  }
  if (ymd(start) === ymd(end)) return `${longDay.format(start)}, ${time.format(start)} – ${time.format(end)}`
  return `${longDay.format(start)}, ${time.format(start)} – ${longDay.format(end)}, ${time.format(end)}`
}

/* ---------- data ---------- */
const cache = new Map()

function load(from, to) {
  const key = `${+from}/${+to}`
  if (!cache.has(key)) {
    if (!cache.size) loadedAt = Date.now()
    const job = Promise.all(calendars.map(async (cal) =>
      (await queryEvents(cal.href, from, to)).flatMap((entry) => {
        try {
          return expand(entry.text, from, to).map((o) => ({ ...o, entry, cal }))
        } catch (e) {
          console.warn('Événement illisible', entry.href, e)
          return []
        }
      }),
    )).then((all) => all.flat())
    job.catch(() => cache.delete(key))
    cache.set(key, job)
  }
  return cache.get(key)
}

async function visible(from, to) {
  return (await load(from, to)).filter((o) => !hidden.has(o.cal.href))
}

function refresh() {
  cache.clear()
  redraw()
}

function redraw() {
  calendar.refetchEvents()
  drawMini()
}

/* ---------- side panel ---------- */
async function drawMini() {
  const first = new Date(miniMonth.getFullYear(), miniMonth.getMonth(), 1)
  const from = addDays(first, -((first.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i))
  const head = document.createElement('div')
  head.className = 'mini-head'
  head.innerHTML = `<strong></strong>
    <button class="icon" data-do="mini-prev" aria-label="Mois précédent"><svg><use href="#i-prev"/></svg></button>
    <button class="icon" data-do="mini-next" aria-label="Mois suivant"><svg><use href="#i-next"/></svg></button>`
  $('strong', head).textContent = monthYear.format(first)
  const grid = document.createElement('div')
  grid.className = 'mini-grid'
  for (const d of days.slice(0, 7)) {
    const s = document.createElement('span')
    s.textContent = fmt({ weekday: 'narrow' }).format(d)
    s.ariaHidden = 'true'
    grid.append(s)
  }
  const cells = new Map()
  for (const d of days) {
    const b = document.createElement('button')
    b.dataset.date = ymd(d)
    b.textContent = d.getDate()
    b.ariaLabel = longDay.format(d)
    b.classList.toggle('other', d.getMonth() !== first.getMonth())
    if (ymd(d) === ymd(new Date())) b.ariaCurrent = 'date'
    b.ariaPressed = String(ymd(d) === ymd(selected))
    const dots = document.createElement('i')
    b.append(dots)
    cells.set(ymd(d), dots)
    grid.append(b)
  }
  const focused = document.activeElement?.closest?.('#mini') && document.activeElement.dataset
  $('#mini').replaceChildren(head, grid)
  if (focused?.date) $(`[data-date="${focused.date}"]`, grid)?.focus()
  else if (focused?.do) $(`[data-do="${focused.do}"]`, head).focus()

  const events = await visible(from, addDays(from, 42)).catch(() => [])
  for (const o of events) {
    const last = new Date(Math.max(asDate(o.start), asDate(o.end) - 1))
    for (let d = new Date(Math.max(from, day(ymd(asDate(o.start))))); d <= last; d = addDays(d, 1)) {
      const dots = cells.get(ymd(d))
      if (!dots) break
      if (dots.childElementCount < 3 && ![...dots.children].some((x) => x.dataset.c === o.cal.color)) {
        const dot = document.createElement('b')
        dot.style.background = o.cal.color
        dot.dataset.c = o.cal.color
        dots.append(dot)
      }
    }
  }
}

function drawCalendars() {
  $('#cals').replaceChildren(...calendars.map((cal) => {
    const li = document.createElement('li')
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = !hidden.has(cal.href)
    box.style.setProperty('--c', cal.color)
    box.onchange = () => {
      hidden[box.checked ? 'delete' : 'add'](cal.href)
      localStorage.setItem('hidden', JSON.stringify([...hidden]))
      redraw()
    }
    const name = document.createElement('span')
    name.textContent = cal.name
    label.append(box, name)
    if (!cal.writable) {
      const ro = document.createElement('small')
      ro.textContent = 'lecture seule'
      label.append(ro)
    }
    li.append(label)
    return li
  }))
}

/* ---------- navigation ---------- */
const fcView = () => VIEWS[mobile.matches ? 'mobile' : 'desktop'][view]
const miniLeads = () => mobile.matches && view === 'month'

function drawTitle() {
  const month = miniLeads() ? miniMonth : mobile.matches ? selected : calendar.view.currentStart
  const text = mobile.matches ? shortMonth.format(month) : view === 'week' ? calendar.view.title : monthYear.format(month)
  $('#title').textContent = text[0].toUpperCase() + text.slice(1)
}

function layout() {
  document.body.dataset.view = view
  $(mobile.matches ? '#mini-main' : '#mini-side').append($('#mini'))
  for (const b of document.querySelectorAll('[data-view]')) if (b.tagName === 'BUTTON') b.ariaPressed = String(b.dataset.view === view)
  if (calendar.view.type !== fcView()) calendar.changeView(fcView(), selected)
  drawTitle()
}

function setView(v) {
  view = v
  localStorage.setItem('view', v)
  layout()
}

function goTo(date) {
  selected = date
  miniMonth = new Date(date.getFullYear(), date.getMonth(), 1)
  calendar.gotoDate(date)
  drawMini()
  drawTitle()
}

function move(step) {
  if (miniLeads() || view !== 'week') {
    const base = miniLeads() ? miniMonth : calendar.view.currentStart
    const first = new Date(base.getFullYear(), base.getMonth() + step, 1)
    const now = new Date()
    goTo(first.getMonth() === now.getMonth() && first.getFullYear() === now.getFullYear() ? now : first)
  } else goTo(addDays(calendar.view.currentStart, step * (mobile.matches ? 3 : 7)))
}

const toggleSide = (open) => document.body.classList.toggle(mobile.matches ? 'side-open' : 'side-closed', open)

/* ---------- card ---------- */
function showCard(occurrence, anchor) {
  current = occurrence
  const card = $('#card')
  $('.dot', card).style.background = occurrence.cal.color
  $('h2', card).textContent = occurrence.title || '(Sans titre)'
  const rows = { when: whenText(occurrence), location: occurrence.location, description: occurrence.description }
  for (const [name, value] of Object.entries(rows)) {
    $(`[data-f=${name}]`, card).hidden = !value
    $(`[data-f=${name}] span`, card).textContent = value
  }
  $('[data-f=repeat]', card).hidden = !occurrence.recurring
  $('.cal-name', card).textContent = occurrence.cal.name
  $('.actions', card).hidden = !occurrence.cal.writable
  card.showPopover()
  if (mobile.matches) return card.removeAttribute('style')
  const a = anchor.getBoundingClientRect()
  const c = card.getBoundingClientRect()
  const left = a.right + 8 + c.width < innerWidth ? a.right + 8 : a.left - 8 - c.width
  card.style.left = Math.max(8, Math.min(left, innerWidth - c.width - 8)) + 'px'
  card.style.top = Math.max(8, Math.min(a.top, innerHeight - c.height - 8)) + 'px'
}

/* ---------- editor ---------- */
const form = $('#editor form')
const f = form.elements

function openEditor(values, occurrence) {
  current = occurrence
  const series = occurrence?.recurring
  const shared = occurrence && master(occurrence.entry.text)
  const { start, end, allDay } = values
  const [s, e] = [asDate(start), allDay ? addDays(asDate(end), -1) : asDate(end)]
  form.reset()
  $('.error', form).hidden = true
  $('#editor-title').textContent = occurrence ? "Modifier l'événement" : 'Nouvel événement'
  f.title.value = series ? shared.title : values.title ?? ''
  f.location.value = series ? shared.location : values.location ?? ''
  f.description.value = series ? shared.description : values.description ?? ''
  f.allDay.checked = allDay
  f.startDate.value = ymd(s)
  f.endDate.value = ymd(e < s ? s : e)
  f.startTime.value = allDay ? '09:00' : hm(s)
  f.endTime.value = allDay ? '10:00' : hm(e)

  f.calendar.replaceChildren(...calendars.filter((c) => c.writable).map((c) => new Option(c.name, c.href)))
  f.calendar.value = occurrence?.cal.href ?? localStorage.getItem('calendar') ?? ''
  if (f.calendar.selectedIndex < 0) f.calendar.selectedIndex = 0
  f.calendar.disabled = !!occurrence

  f.allDay.disabled = f.startDate.disabled = f.endDate.disabled = !!series
  f.startTime.disabled = f.endTime.disabled = !!series && !shared.timeEditable
  $('#series-note').hidden = !series
  $('#series-note').textContent = 'Les changements s’appliquent à toute la série.' +
    (series && !allDay && !shared.timeEditable ? ' L’heure n’est pas modifiable ici, car certaines dates ont été déplacées ou supprimées.' : '')
  syncAllDay()
  $('#editor').showModal()
}

function syncAllDay() {
  for (const el of [f.startTime, f.endTime]) {
    el.hidden = f.allDay.checked
    el.required = !f.allDay.checked
  }
}

function readForm() {
  const texts = { title: f.title.value.trim(), location: f.location.value.trim(), description: f.description.value }
  if (f.allDay.checked) {
    const end = ymd(addDays(day(f.endDate.value), 1))
    if (f.endDate.value < f.startDate.value) throw new Error('La fin doit être après le début.')
    return { ...texts, start: f.startDate.value, end }
  }
  const start = new Date(`${f.startDate.value}T${f.startTime.value}`)
  const end = new Date(`${f.endDate.value}T${f.endTime.value}`)
  if (end <= start) throw new Error('La fin doit être après le début.')
  return { ...texts, start, end }
}

async function save() {
  const v = readForm()
  if (!current) {
    const uid = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
    localStorage.setItem('calendar', f.calendar.value)
    return put(f.calendar.value + uid + '.ics', create({ ...v, uid }))
  }
  const { entry, recurring, start, end } = current
  let changes = v
  if (recurring) {
    changes = { title: v.title, location: v.location, description: v.description }
    const moved = typeof start !== 'string' && (hm(start) !== hm(v.start) || hm(end) !== hm(v.end))
    if (moved) Object.assign(changes, { shift: v.start - start, duration: v.end - v.start })
  } else if (String(v.start) === String(start) && String(v.end) === String(end)) {
    delete changes.start
    delete changes.end
  }
  return put(entry.href, update(entry.text, changes), entry.etag)
}

form.onsubmit = async (event) => {
  event.preventDefault()
  const button = $('.primary', form)
  button.disabled = true
  try {
    await save()
    $('#editor').close()
    toast(current ? 'Événement modifié' : 'Événement créé')
    refresh()
  } catch (e) {
    $('.error', form).textContent = e.message + (e.status === 412 ? ' Ferme ce formulaire puis rouvre l’événement.' : '')
    $('.error', form).hidden = false
    if (e.status === 412) refresh()
  } finally {
    button.disabled = false
  }
}
f.allDay.onchange = syncAllDay
// Keep the duration when the start moves.
let before
for (const el of [f.startDate, f.startTime]) {
  el.onfocus = () => { before = new Date(`${f.startDate.value}T${f.startTime.value}`) }
  el.onchange = () => {
    const now = new Date(`${f.startDate.value}T${f.startTime.value}`)
    const end = new Date(+new Date(`${f.endDate.value}T${f.endTime.value}`) + (now - before))
    if (isNaN(end)) return
    if (!f.endDate.disabled) f.endDate.value = ymd(end)
    f.endTime.value = hm(end)
    before = now
  }
}

function newEvent(date = selected) {
  const now = new Date()
  const hour = ymd(date) === ymd(now) ? Math.min(now.getHours() + 1, 22) : 9
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour)
  openEditor({ start, end: new Date(+start + 3600e3), allDay: false })
}

/* ---------- changes outside the editor ---------- */
let toastTimer
function toast(text, undo) {
  const el = $('#toast')
  $('span', el).textContent = text
  const button = $('button', el)
  button.hidden = !undo
  button.onclick = async () => {
    el.hidePopover()
    try {
      await undo()
    } catch (e) {
      toast(e.message)
    }
    refresh()
  }
  el.hidePopover()
  el.showPopover()
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.hidePopover(), undo ? 8000 : 4000)
}

async function deleteCurrent() {
  const { entry, recurring, title } = current
  $('#card').hidePopover()
  if (recurring) {
    const box = $('#confirm')
    $('#confirm-text').textContent = `Supprimer « ${title || 'Sans titre'} » et toutes ses répétitions, passées et à venir ?`
    box.returnValue = ''
    box.showModal()
    await new Promise((done) => box.addEventListener('close', done, { once: true }))
    if (box.returnValue !== 'yes') return
  }
  try {
    await remove(entry.href, entry.etag)
    toast('Événement supprimé', () => put(entry.href, entry.text))
  } catch (e) {
    toast(e.message)
  }
  refresh()
}

async function dragged(info) {
  const { entry } = info.event.extendedProps.occurrence
  const { allDay, start, end } = info.event
  const stop = end ?? (allDay ? addDays(start, 1) : new Date(+start + 3600e3))
  const range = allDay ? { start: ymd(start), end: ymd(stop) } : { start, end: stop }
  try {
    const res = await put(entry.href, update(entry.text, range), entry.etag)
    const etag = res.headers.get('ETag')
    toast('Événement déplacé', etag && (() => put(entry.href, entry.text, etag)))
  } catch (e) {
    info.revert()
    toast(e.message)
  }
  refresh()
}

/* ---------- start ---------- */
const actions = {
  new: () => newEvent(),
  menu: () => toggleSide(),
  today: () => goTo(new Date()),
  prev: () => move(-1),
  next: () => move(1),
  'mini-prev': () => shiftMini(-1),
  'mini-next': () => shiftMini(1),
  edit: () => { const o = current; $('#card').hidePopover(); openEditor(o, o) },
  delete: deleteCurrent,
  cancel: () => $('#editor').close(),
}

function shiftMini(step) {
  if (miniLeads()) return move(step)
  miniMonth = new Date(miniMonth.getFullYear(), miniMonth.getMonth() + step, 1)
  drawMini()
}

function listen() {
  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-do], button[data-view], button[data-date]')
    if (!button || !calendar) return
    if (button.dataset.do) actions[button.dataset.do]()
    else if (button.dataset.view) setView(button.dataset.view)
    else goTo(day(button.dataset.date))
  })
  $('#scrim').onclick = () => toggleSide(false)
  document.addEventListener('keydown', (e) => {
    if (!calendar || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, dialog, [popover]')) return
    if (e.key === 'Escape') return mobile.matches && toggleSide(false)
    const run = { t: actions.today, n: actions.new, m: () => setView('month'), s: () => setView('week'), l: () => setView('list'),
      ArrowLeft: actions.prev, ArrowRight: actions.next }[e.key]
    if (run) {
      e.preventDefault()
      run()
    }
  })
  let x, y
  const swipe = $('#mini-main')
  swipe.addEventListener('touchstart', (e) => { ({ clientX: x, clientY: y } = e.touches[0]) }, { passive: true })
  swipe.addEventListener('touchend', (e) => {
    const { clientX, clientY } = e.changedTouches[0]
    if (Math.abs(clientX - x) > 50 && Math.abs(clientX - x) > 2 * Math.abs(clientY - y)) move(clientX < x ? 1 : -1)
  }, { passive: true })
  mobile.addEventListener('change', () => {
    document.body.classList.remove('side-open')
    if (calendar) layout()
  })
  // Phones write to the same calendars: reload when coming back to the page.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - loadedAt > 60e3) refresh()
  })
}

function mount() {
  calendar = new Calendar($('#calendar'), {
    plugins: [theme, dayGrid, timeGrid, list, interaction],
    locale: fr,
    initialView: fcView(),
    headerToolbar: false,
    height: '100%',
    nowIndicator: true,
    scrollTime: '07:30:00',
    dayMaxEvents: true,
    selectable: true,
    selectMirror: true,
    longPressDelay: 350,
    eventInteractive: true,
    navLinks: false,
    noEventsContent: 'Rien de prévu',
    slotHeaderFormat: { hour: '2-digit', minute: '2-digit' },
    slotHeaderInnerClass: 'hour',
    eventTimeFormat: { hour: '2-digit', minute: '2-digit' },
    views: {
      timeGridThreeDay: { type: 'timeGrid', duration: { days: 3 } },
      list: {
        listDayFormat: { weekday: 'long', day: 'numeric', month: 'long' },
        listDayAltFormat: false,
        listDaysClass: 'lv-days',
        listDayClass: 'lv-day',
        listDayHeaderClass: 'lv-head',
        listDayBodyClass: 'lv-body',
        listItemEventClass: 'lv-event',
        listItemEventInnerClass: 'lv-inner',
        listItemEventTimeClass: 'lv-time',
        listItemEventTitleClass: 'lv-title',
      },
    },
    events: (info, done, fail) => visible(info.start, info.end).then((found) => done(found.map((o) => ({
      title: o.title || '(Sans titre)',
      start: o.start,
      end: o.end,
      allDay: o.allDay,
      color: o.cal.color,
      display: 'block',
      editable: o.cal.writable && !o.recurring,
      extendedProps: { occurrence: o },
    }))), (e) => { toast(e.message); fail(e) }),
    loading: (on) => { $('#progress').hidden = !on },
    datesSet: () => drawTitle(),
    eventClick: (info) => { info.jsEvent.preventDefault(); showCard(info.event.extendedProps.occurrence, info.el) },
    select: ({ start, end, allDay }) => {
      calendar.unselect()
      if (allDay && addDays(start, 1) >= end && view === 'month') newEvent(start)
      else openEditor({ start: allDay ? ymd(start) : start, end: allDay ? ymd(end) : end, allDay })
    },
    eventDrop: dragged,
    eventResize: dragged,
  })
  calendar.render()
}

async function start() {
  const state = $('#state')
  state.hidden = true
  $('#progress').hidden = false
  try {
    const { extraCalendars } = await (await fetch('/config.json')).json()
    calendars = (await listCalendars(extraCalendars)).map((c, i) => ({ ...c, color: c.color ?? COLORS[i % COLORS.length] }))
    if (!calendars.length) throw new Error('Aucun calendrier sur ce compte. Crée-en un dans Radicale, puis réessaie.')
    if (!calendar) mount()
    drawCalendars()
    layout()
    drawMini()
    const canWrite = calendars.some((c) => c.writable)
    document.querySelectorAll('[data-do=new]').forEach((b) => { b.disabled = !canWrite })
    calendar.setOption('selectable', canWrite)
  } catch (e) {
    $('#progress').hidden = true
    $('p', state).textContent = e.message
    $('button', state).onclick = start
    state.hidden = false
  }
}

listen()
start()
