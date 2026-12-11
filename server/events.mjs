/**
 * Live events near a point (concerts, comedy, theater and musicals, arts, sports, family shows) from the
 * Ticketmaster Discovery API. Needs TICKETMASTER_KEY (free at developer.ticketmaster.com: 5,000 calls a day,
 * 5 per second). Tickets are bought on Ticketmaster's own page; this server never sells or holds tickets.
 */
const base = 'https://app.ticketmaster.com/discovery/v2/events.json';
// Ticketmaster's classification names. "All" sends none, which includes every kind of event.
export const EVENT_KINDS = {
  All: undefined, Concerts: 'music', Comedy: 'comedy', 'Theater & musicals': 'theatre', Arts: 'arts & theatre',
  Sports: 'sports', Family: 'family',
};
const PAGE_SIZE = 30;
// Ticketmaster refuses pages past size * page = 1,000.
const MAX_PAGE = Math.floor(1000 / PAGE_SIZE) - 1;
const validDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value + 'T00:00:00Z'));

export function createEvents({ fail, location, searchLimit, clientAddress }) {
  const key = process.env.TICKETMASTER_KEY?.trim();

  function clean(e) {
    const venue = e._embedded?.venues?.[0];
    const lat = Number(venue?.location?.latitude);
    const lng = Number(venue?.location?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    const c = e.classifications?.find(item => item.primary) ?? e.classifications?.[0];
    const named = (item) => item?.name && item.name !== 'Undefined' ? item.name : undefined;
    const price = e.priceRanges?.find(p => Number.isFinite(p.min));
    // The widest 16:9 picture under 1,200 px, else any picture.
    const images = (e.images ?? []).filter(img => typeof img.url === 'string' && img.url.startsWith('https://'));
    const image = images.filter(img => img.ratio === '16_9' && img.width <= 1200).sort((a, b) => b.width - a.width)[0] ?? images[0];
    const address = [venue.address?.line1, venue.city?.name, venue.state?.stateCode ?? venue.country?.countryCode]
      .filter(Boolean).join(', ');
    return {
      id: 'tm:' + e.id, title: e.name, point: { latitude: lat, longitude: lng },
      address: [venue.name, address].filter(Boolean).join(' · '),
      event: {
        date: e.dates?.start?.localDate, time: e.dates?.start?.timeTBA || e.dates?.start?.noSpecificTime ? undefined : e.dates?.start?.localTime,
        startsAt: e.dates?.start?.dateTime, status: e.dates?.status?.code, venue: venue.name,
        kind: named(c?.segment), genre: named(c?.genre), url: typeof e.url === 'string' && e.url.startsWith('https://') ? e.url : undefined,
        image: image?.url, price: price ? { min: price.min, max: price.max, currency: price.currency } : undefined,
        source: 'Ticketmaster',
      },
    };
  }

  return async function events(input, req) {
    if (!key) throw fail(503, 'Events aren’t connected yet. Add a Ticketmaster key to the server.');
    if (!Object.hasOwn(EVENT_KINDS, input.kind ?? 'All')) throw fail(400, 'Choose a kind of event.');
    const point = location(input.point);
    const radius = input.radius === undefined ? 25 : input.radius;
    if (![5, 10, 25, 50].includes(radius)) throw fail(400, 'Choose a distance.');
    const page = input.page === undefined ? 0 : input.page;
    if (!Number.isInteger(page) || page < 0 || page > MAX_PAGE) throw fail(400, 'Invalid page.');
    if (input.from !== undefined && !validDay(input.from) || input.to !== undefined && !validDay(input.to)) {
      throw fail(400, 'Choose valid dates.');
    }
    if (input.from && input.to && input.to < input.from) throw fail(400, 'The end date must be on or after the start date.');
    if (!searchLimit(clientAddress(req))) throw fail(429, 'Too many searches. Try again in a minute.');

    // Dates are the traveler's calendar days. Ticketmaster filters in UTC, so widen by a day each side
    // and let the app drop anything outside the trip by the event's local date.
    const now = new Date();
    const start = input.from ? new Date(Date.parse(input.from + 'T00:00:00Z') - 86400000) : now;
    const params = new URLSearchParams({
      apikey: key, latlong: point.latitude + ',' + point.longitude, radius: String(radius), unit: 'km',
      size: String(PAGE_SIZE), page: String(page), sort: 'date,asc', locale: '*',
      startDateTime: (start < now ? now : start).toISOString().replace(/\.\d+Z$/, 'Z'),
    });
    if (input.to) params.set('endDateTime', new Date(Date.parse(input.to + 'T00:00:00Z') + 2 * 86400000).toISOString().replace(/\.\d+Z$/, 'Z'));
    const kind = EVENT_KINDS[input.kind ?? 'All'];
    if (kind) params.set('classificationName', kind);

    const response = await fetch(base + '?' + params, { signal: AbortSignal.timeout(9000) });
    if (!response.ok) {
      console.warn('Ticketmaster response:', response.status);
      if (response.status === 429) throw fail(503, 'Event search is busy right now. Try again shortly.');
      throw fail(502, 'Event search is temporarily unavailable.');
    }
    const result = await response.json();
    const list = (result._embedded?.events ?? []).map(clean).filter(Boolean)
      .filter(e => !input.from || !e.event.date || e.event.date >= input.from)
      .filter(e => !input.to || !e.event.date || e.event.date <= input.to);
    const pages = Number(result.page?.totalPages) || 0;
    return {
      events: list, total: Number(result.page?.totalElements) || list.length,
      next: page + 1 < pages && page + 1 <= MAX_PAGE ? page + 1 : null,
    };
  };
}
