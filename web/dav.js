// Minimal CalDAV client. Hrefs are Radicale paths; /dav is the local relay.
const DAV = 'DAV:'
const CAL = 'urn:ietf:params:xml:ns:caldav'
const APPLE = 'http://apple.com/ns/ical/'

export class HttpError extends Error {
  constructor(status) {
    super(
      { 401: 'Connexion refusée.', 403: "Ce compte n'a pas le droit de faire ça.", 404: "Cet élément n'existe plus.",
        412: "Cet événement a été modifié ailleurs entre-temps. Rien n'a été écrasé." }[status] ?? `Erreur du serveur (${status}).`,
    )
    this.status = status
  }
}

async function request(method, href, headers = {}, body) {
  let res
  try {
    res = await fetch('/dav' + href, { method, headers, body, cache: 'no-store' })
  } catch {
    throw new Error('Serveur injoignable.')
  }
  if (!res.ok) throw new HttpError(res.status)
  return res
}

async function multistatus(method, href, depth, body) {
  const res = await request(method, href, { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body)
  const xml = new DOMParser().parseFromString(await res.text(), 'application/xml')
  return [...xml.getElementsByTagNameNS(DAV, 'response')].map((node) => {
    const ok = [...node.getElementsByTagNameNS(DAV, 'propstat')].find((p) =>
      p.getElementsByTagNameNS(DAV, 'status')[0]?.textContent.includes(' 200'))
    return {
      href: new URL(node.getElementsByTagNameNS(DAV, 'href')[0].textContent, location.origin).pathname,
      all: (ns, name) => (ok ? [...ok.getElementsByTagNameNS(ns, name)] : []),
      text: (ns, name) => ok?.getElementsByTagNameNS(ns, name)[0]?.textContent.trim() ?? '',
    }
  })
}

const PROPS = `<?xml version="1.0"?><propfind xmlns="DAV:" xmlns:C="${CAL}" xmlns:A="${APPLE}"><prop>
<resourcetype/><displayname/><current-user-privilege-set/><A:calendar-color/><C:supported-calendar-component-set/></prop></propfind>`

function toCalendar(r) {
  if (!r.all(CAL, 'calendar').length) return null
  const kinds = r.all(CAL, 'comp').map((c) => c.getAttribute('name'))
  if (kinds.length && !kinds.includes('VEVENT')) return null
  const color = r.text(APPLE, 'calendar-color')
  return {
    href: r.href,
    name: r.text(DAV, 'displayname') || decodeURIComponent(r.href.split('/').at(-2)),
    color: /^#[0-9a-f]{6}/i.test(color) ? color.slice(0, 7) : null,
    writable: ['all', 'write', 'write-content'].some((p) => r.all(DAV, p).length),
  }
}

export async function listCalendars(extra) {
  const [me] = await multistatus('PROPFIND', '/', '0',
    '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><current-user-principal/></prop></propfind>')
  const home = me.all(DAV, 'current-user-principal')[0]?.getElementsByTagNameNS(DAV, 'href')[0]?.textContent
  if (!home) throw new HttpError(401)
  const shared = extra.map((href) =>
    multistatus('PROPFIND', encodeURI(decodeURI(href)), '0', PROPS).catch((e) => {
      if (e.status === 403 || e.status === 404) return []
      throw e
    }))
  const found = (await Promise.all([multistatus('PROPFIND', home, '1', PROPS), ...shared])).flat().map(toCalendar)
  return [...new Map(found.filter(Boolean).map((c) => [c.href, c])).values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'))
}

const stamp = (d) => d.toISOString().replace(/[-:]|\.\d+/g, '')

export async function queryEvents(href, from, to) {
  const list = await multistatus('REPORT', href, '1',
    `<?xml version="1.0"?><C:calendar-query xmlns="DAV:" xmlns:C="${CAL}"><prop><getetag/><C:calendar-data/></prop><C:filter>
<C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="${stamp(from)}" end="${stamp(to)}"/></C:comp-filter></C:comp-filter>
</C:filter></C:calendar-query>`)
  return list.map((r) => ({ href: r.href, etag: r.text(DAV, 'getetag'), text: r.text(CAL, 'calendar-data') })).filter((e) => e.text)
}

// Without an etag the file must not exist yet; with one it must be unchanged.
export const put = (href, text, etag) =>
  request('PUT', href, { 'Content-Type': 'text/calendar; charset=utf-8', ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }) }, text)

export const remove = (href, etag) => request('DELETE', href, { 'If-Match': etag })
