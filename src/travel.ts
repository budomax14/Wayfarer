export type Point = { latitude: number; longitude: number };
export type Category = 'Attractions' | 'Museums' | 'Food' | 'Outdoors';
export type Transport = 'Bus' | 'Train' | 'Car rental';
/** A Google photo reference. `authors` must be shown wherever the photo is shown. */
export type Photo = { name: string; width?: number; height?: number; authors: { name: string; uri?: string }[] };
export type Place = {
  id: string; title: string; address?: string; point: Point; rating?: number;
  reviews?: number; open?: boolean; close?: string; offset?: number; hours?: string[];
  map?: string; website?: string; status?: string; example?: boolean;
  /** Live places only. Kept in memory for the session; never saved to the device. */
  photos?: Photo[];
};
export type Destination = Place & { region?: string };
/**
 * A stop on a trip day. `depart` is when to head out to it and `leave` is when to leave it for the next stop,
 * both "HH:MM" in the destination's local time. Each one gets a reminder on dated trips.
 */
export type Saved = {
  id: string; day: number; example?: Place; depart?: string; leave?: string;
  /** When the traveler chose to leave this stop (ms since epoch). Its leave reminder and the next stop's head-out reminder are dropped. */
  left?: number;
};
/**
 * A trip to one destination. Live (Google) destinations and stops are stored by place ID only and
 * re-fetched when needed; sample destinations are stored whole in `example`.
 * With dates, the number of days follows the dates. Without dates, `days` is set by the traveler.
 */
export type Trip = {
  id: string; name: string; destinationId: string; example?: Destination;
  start?: string; end?: string; days: number; stops: Saved[];
};
export const MAX_TRIP_DAYS = 30;
export const categories: Category[] = ['Attractions', 'Museums', 'Food', 'Outdoors'];
export const transportModes: Transport[] = ['Bus', 'Train', 'Car rental'];
export const apiUrl = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '');
// Booking.com affiliate ID. Not a secret: it appears in every link the app opens.
const bookingAid = process.env.EXPO_PUBLIC_BOOKING_AID?.trim();
const demo = (id: string, title: string, latitude: number, longitude: number, address?: string): Place =>
  ({ id, title, address, point: { latitude, longitude }, example: true });
export const destinations: Destination[] = [
  { ...demo('toronto', 'Toronto', 43.6532, -79.3832), region: 'Ontario, Canada' },
  { ...demo('niagara', 'Niagara Falls', 43.0896, -79.0849), region: 'Ontario, Canada' },
  { ...demo('new-york', 'New York', 40.7128, -74.006), region: 'New York, United States' },
];
const catalog: Record<string, [Category, Place][]> = {
  toronto: [
    ['Attractions', demo('cn', 'CN Tower', 43.6426, -79.3871, '290 Bremner Blvd')],
    ['Attractions', demo('ripleys', "Ripley's Aquarium of Canada", 43.6424, -79.386, '288 Bremner Blvd')],
    ['Museums', demo('rom', 'Royal Ontario Museum', 43.6677, -79.3948, "100 Queen’s Park")],
    ['Museums', demo('ago', 'Art Gallery of Ontario', 43.6536, -79.3925, '317 Dundas St W')],
    ['Food', demo('market', 'St. Lawrence Market', 43.6487, -79.3715, '93 Front St E')],
    ['Outdoors', demo('high', 'High Park', 43.6465, -79.4637, '1873 Bloor St W')],
  ],
  niagara: [
    ['Attractions', demo('falls', 'Horseshoe Falls', 43.0773, -79.0756)],
    ['Attractions', demo('journey', 'Journey Behind the Falls', 43.0797, -79.078)],
    ['Museums', demo('nfm', 'Niagara Falls History Museum', 43.0891, -79.0916)],
    ['Food', demo('tablerock', 'Table Rock House Restaurant', 43.0797, -79.0782)],
    ['Outdoors', demo('glen', 'Niagara Glen Nature Centre', 43.1266, -79.0617)],
  ],
  'new-york': [
    ['Attractions', demo('empire', 'Empire State Building', 40.7484, -73.9857)],
    ['Attractions', demo('times', 'Times Square', 40.758, -73.9855)],
    ['Museums', demo('met', 'The Metropolitan Museum of Art', 40.7794, -73.9632)],
    ['Food', demo('chelsea', 'Chelsea Market', 40.7424, -74.0061)],
    ['Outdoors', demo('central', 'Central Park', 40.7829, -73.9654)],
  ],
};
export function examples(id: string, category: Category) {
  return (catalog[id] ?? []).filter(([group]) => group === category).map(([, place]) => place);
}

export async function request<T>(path: string, input?: object, signal?: AbortSignal): Promise<T> {
  if (!apiUrl) throw new Error('Live search requires a connected Places service.');
  let response: Response;
  try {
    response = await fetch(apiUrl + path, {
      method: input ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
      body: input ? JSON.stringify(input) : undefined, signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Can’t reach the search service. Check your connection and try again.');
  }
  let data: any = null;
  try { data = await response.json(); } catch { /* not JSON, e.g. a proxy error page */ }
  if (!response.ok || data === null) {
    const fallback = response.status === 429 ? 'Too many searches. Try again in a minute.' :
      'Search is temporarily unavailable. Try again shortly.';
    throw new Error(typeof data?.error === 'string' && data.error ? data.error : fallback);
  }
  return data as T;
}

export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function closing(place: Place) {
  if (place.status === 'CLOSED_PERMANENTLY') return 'Permanently closed';
  if (place.status === 'CLOSED_TEMPORARILY') return 'Temporarily closed';
  if (place.open === undefined) return 'Hours unavailable';
  if (!place.open) return 'Closed now';
  if (!place.close || place.offset === undefined) return 'Open now';
  const local = new Date(Date.parse(place.close) + place.offset * 60000);
  if (Number.isNaN(local.getTime())) return 'Open now';
  const today = new Date(Date.now() + place.offset * 60000);
  const time = local.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  return local.toISOString().slice(0, 10) === today.toISOString().slice(0, 10) ? 'Open · Closes ' + time :
    'Open · Closes ' + local.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }) + ' ' + time;
}
const placeScore = (p: Place) => (p.rating ?? 0) * (p.reviews ?? 0) / ((p.reviews ?? 0) + 30) +
  (p.open ? 0.25 : 0);
export function recommended(places: Place[]) {
  return places.filter(p => !p.status || p.status === 'OPERATIONAL').sort((a, b) => placeScore(b) - placeScore(a)).slice(0, 3);
}
export type Sort = 'Recommended' | 'Highest rated' | 'Most reviewed';
export const sorts: Sort[] = ['Recommended', 'Highest rated', 'Most reviewed'];
/** Returns a sorted copy. Places without a rating go last when sorting by rating. */
export function sortPlaces(places: Place[], sort: Sort) {
  const list = [...places];
  if (sort === 'Highest rated') {
    return list.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (b.reviews ?? 0) - (a.reviews ?? 0));
  }
  if (sort === 'Most reviewed') return list.sort((a, b) => (b.reviews ?? 0) - (a.reviews ?? 0));
  return list.sort((a, b) => placeScore(b) - placeScore(a));
}
/** Where the next "Show more" request continues: an area of the search grid and Google's page token. */
export type PageCursor = { tile: number; pageToken?: string };
export type ExplorePage = { places: Place[]; next: PageCursor | null; area: number; areas: number };
/** Adds places not already in the list, keeping the original order. */
export function mergePlaces(current: Place[], added: Place[]) {
  const seen = new Set(current.map(p => p.id));
  return [...current, ...added.filter(p => !seen.has(p.id) && seen.add(p.id))];
}
/** A short, factual line explaining why a live place was recommended. Empty for sample places. */
export function reason(p: Place) {
  if (p.example) return '';
  const parts: string[] = [];
  const reviews = p.reviews ?? 0;
  if (p.rating !== undefined && p.rating >= 4.5 && reviews >= 500) parts.push('Top rated across ' + reviews.toLocaleString() + ' reviews');
  else if (p.rating !== undefined && p.rating >= 4.3 && reviews >= 50) parts.push('Highly rated');
  else if (reviews >= 1000) parts.push('Popular with visitors');
  if (p.open) parts.push('open now');
  if (!parts.length) return '';
  const text = parts.join(', ');
  return 'Why: ' + text.charAt(0).toUpperCase() + text.slice(1);
}

export const mapSearch = (query: string) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(query);
export function mapPlace(place: Place, origin?: Point) {
  const point = place.point as Point | undefined;
  if (!point || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) {
    return place.map || mapSearch([place.title, place.address].filter(Boolean).join(', '));
  }
  if (!origin) return place.map || mapSearch(point.latitude + ',' + point.longitude);
  const params = new URLSearchParams({
    api: '1', origin: origin.latitude + ',' + origin.longitude,
    destination: point.latitude + ',' + point.longitude,
  });
  return 'https://www.google.com/maps/dir/?' + params.toString();
}
export function lodgingUrl(provider: 'Hotels' | 'Airbnb', city: string, from: string, to: string, guests: string) {
  if (provider === 'Hotels') {
    return 'https://www.booking.com/searchresults.html?' + new URLSearchParams({
      ss: city, checkin: from, checkout: to, group_adults: guests, no_rooms: '1',
      ...(bookingAid && /^\d{1,12}$/.test(bookingAid) ? { aid: bookingAid } : {}),
    }).toString();
  }
  return 'https://www.airbnb.com/s/' + encodeURIComponent(city) + '/homes?' +
    new URLSearchParams({ checkin: from, checkout: to, adults: guests }).toString();
}

// ---- Calendar dates (YYYY-MM-DD strings, compared as UTC calendar days) ----
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const parseDate = (value: string) => new Date(value + 'T00:00:00Z');
export function todayString(now = new Date()) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
export function addDays(value: string, count: number) {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
export function dayDiff(from: string, to: string) {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86400000);
}
export function formatDate(value: string, options: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return parseDate(value).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
}
/** Weeks of a month for a calendar grid; empty cells are null. `month` is YYYY-MM. */
export function monthGrid(month: string) {
  const first = parseDate(month + '-01');
  const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: (string | null)[] = Array(first.getUTCDay()).fill(null);
  for (let d = 1; d <= length; d++) cells.push(month + '-' + String(d).padStart(2, '0'));
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
export function shiftMonth(month: string, count: number) {
  const date = parseDate(month + '-01');
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 7);
}

// ---- Trips ----
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const tripDays = (trip: Trip) => trip.start && trip.end ? dayDiff(trip.start, trip.end) + 1 : Math.max(1, trip.days);
export function dayLabel(trip: Trip | undefined, day: number) {
  return trip?.start ? 'Day ' + day + ' · ' + formatDate(addDays(trip.start, day - 1)) : 'Day ' + day;
}
export function tripDates(trip: Trip) {
  const days = tripDays(trip);
  const count = days + (days === 1 ? ' day' : ' days');
  if (!trip.start || !trip.end) return 'No dates yet · ' + count;
  const range = trip.start === trip.end ? formatDate(trip.start) :
    formatDate(trip.start, { month: 'short', day: 'numeric' }) + ' – ' + formatDate(trip.end, { month: 'short', day: 'numeric', year: 'numeric' });
  return range + ' · ' + count;
}
/** Returns an error message, or '' when the dates are acceptable (both empty is fine). */
export function checkTripDates(start: string, end: string) {
  if (!start && !end) return '';
  if (!start || !end) return 'Choose both a start and an end date, or clear both.';
  if (!validDate(start) || !validDate(end)) return 'Choose valid dates.';
  if (end < start) return 'The end date must be on or after the start date.';
  if (dayDiff(start, end) + 1 > MAX_TRIP_DAYS) return 'Trips can be up to ' + MAX_TRIP_DAYS + ' days.';
  return '';
}
/** Applies new dates (or none). Stops on days past the new end move to the last day so nothing is lost. */
export function withDates(trip: Trip, start?: string, end?: string): Trip {
  const next: Trip = { ...trip, start: start || undefined, end: end || undefined };
  if (!next.start || !next.end) next.days = Math.max(1, trip.start && trip.end ? tripDays(trip) : trip.days);
  const days = tripDays(next);
  return { ...next, stops: next.stops.map(stop => stop.day > days ? { ...stop, day: days } : stop) };
}
export function addDay(trip: Trip): Trip {
  return trip.start ? trip : { ...trip, days: Math.min(MAX_TRIP_DAYS, tripDays(trip) + 1) };
}
/** Removes a day from an undated trip along with its stops; later days move up by one. */
export function removeDay(trip: Trip, day: number): Trip {
  if (trip.start || tripDays(trip) <= 1) return trip;
  return {
    ...trip, days: tripDays(trip) - 1,
    stops: trip.stops.filter(stop => stop.day !== day).map(stop => stop.day > day ? { ...stop, day: stop.day - 1 } : stop),
  };
}
export function addStop(trip: Trip, place: Place, day: number): Trip {
  // Saving a place again (e.g. to another day) keeps the times already set for it.
  const old = trip.stops.find(item => item.id === place.id);
  const stop: Saved = { id: place.id, day: Math.min(Math.max(1, day), tripDays(trip)), example: place.example ? place : undefined,
    ...(old?.depart ? { depart: old.depart } : {}), ...(old?.leave ? { leave: old.leave } : {}) };
  return { ...trip, stops: [...trip.stops.filter(item => item.id !== place.id), stop] };
}
export const removeStop = (trip: Trip, id: string): Trip => ({ ...trip, stops: trip.stops.filter(item => item.id !== id) });
/** Moves a stop up or down within its day. */
export function reorderStop(trip: Trip, id: string, offset: number): Trip {
  const list = [...trip.stops];
  const index = list.findIndex(item => item.id === id);
  if (index < 0) return trip;
  const sameDay = list.map((item, position) => item.day === list[index].day ? position : -1).filter(position => position >= 0);
  const swap = sameDay[sameDay.indexOf(index) + offset];
  if (swap === undefined) return trip;
  [list[index], list[swap]] = [list[swap], list[index]];
  return { ...trip, stops: list };
}
/** Moves a stop to another day, placing it last on that day. */
export function moveStopToDay(trip: Trip, id: string, day: number): Trip {
  const stop = trip.stops.find(item => item.id === id);
  if (!stop || day < 1 || day > tripDays(trip)) return trip;
  const { left: _left, ...moved } = stop;
  return { ...trip, stops: [...trip.stops.filter(item => item.id !== id), { ...moved, day }] };
}
/** Records that the traveler left a stop now, or clears it with `undefined`. */
export function markLeft(trip: Trip, id: string, at: number | undefined): Trip {
  return { ...trip, stops: trip.stops.map(stop => {
    if (stop.id !== id) return stop;
    const { left: _left, ...rest } = stop;
    return at === undefined ? rest : { ...rest, left: at };
  }) };
}
/** Converts version 1 storage (one stop list per city) to trips. */
export function migrateV1(stored: any): { trips: Trip[]; destinationId?: string } {
  if (!stored || typeof stored !== 'object') return { trips: [] };
  const lists = stored.trips && typeof stored.trips === 'object' ? stored.trips : stored;
  const dayCounts = stored.days && typeof stored.days === 'object' ? stored.days : {};
  const trips: Trip[] = [];
  for (const [cityId, items] of Object.entries(lists)) {
    if (cityId === 'days' || cityId === 'destinationId' || !Array.isArray(items)) continue;
    const stops = (items as Saved[]).filter(item => item && typeof item.id === 'string' && Number.isInteger(item.day) && item.day >= 1);
    const days = Math.min(MAX_TRIP_DAYS, Math.max(1, Number(dayCounts[cityId]) || 1, ...stops.map(item => item.day)));
    if (!stops.length && days === 1) continue;
    trips.push({
      id: 'v1-' + cityId, name: '', destinationId: cityId,
      example: destinations.find(place => place.id === cityId), days, stops,
    });
  }
  return { trips, destinationId: typeof stored.destinationId === 'string' ? stored.destinationId : undefined };
}

// ---- Suggested plans ----
export type Suggestion = { place: Place; day: number };
const score = (p: Place) => (p.rating ?? 0) * (p.reviews ?? 0) / ((p.reviews ?? 0) + 30);
/**
 * True when a place's regular hours say it is closed on the given calendar date.
 * Uses Google's weekday descriptions (Monday first), e.g. "Tuesday: Closed". Unknown hours count as open.
 */
export function closedOn(place: Place, date: string) {
  const line = place.hours?.[(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7];
  return typeof line === 'string' && /:\s*closed\s*$/i.test(line);
}
/**
 * Suggests stops for the open spots in a trip. Existing stops are never moved or removed.
 * Picks the best-rated places, orders them so each one is near the last, then fills days in order,
 * skipping days on which a place is regularly closed (dated trips with known hours only).
 */
export function suggestPlan(trip: Trip, candidates: Place[], perDay: number): Suggestion[] {
  const days = tripDays(trip);
  const free = Array.from({ length: days + 1 }, (_, day) => day === 0 ? 0 :
    Math.max(0, perDay - trip.stops.filter(stop => stop.day === day).length));
  const slots = free.reduce((sum, count) => sum + count, 0);
  const taken = new Set(trip.stops.map(stop => stop.id));
  const unique = new Map<string, Place>();
  for (const place of candidates) {
    const point = place.point as Point | undefined;
    if (taken.has(place.id) || unique.has(place.id) || !point || !Number.isFinite(point.latitude)) continue;
    if (place.status && place.status !== 'OPERATIONAL') continue;
    unique.set(place.id, place);
  }
  // Keep a few extra places in reserve in case some are closed on the days left.
  const pool = [...unique.values()].sort((a, b) => score(b) - score(a)).slice(0, Math.ceil(slots * 1.5));
  if (!pool.length || !slots) return [];
  const route = [pool.shift()!];
  while (pool.length) {
    const last = route[route.length - 1].point;
    let nearest = 0;
    pool.forEach((place, i) => { if (distance(last, place.point) < distance(last, pool[nearest].point)) nearest = i; });
    route.push(pool.splice(nearest, 1)[0]);
  }
  const dateOf = (day: number) => trip.start ? addDays(trip.start, day - 1) : undefined;
  const result: Suggestion[] = [];
  let pointer = free.findIndex(count => count > 0);
  for (const place of route) {
    if (pointer < 0) break;
    const order = [...Array(days - pointer + 1).keys()].map(i => pointer + i).concat([...Array(pointer - 1).keys()].map(i => i + 1));
    const day = order.find(d => free[d] > 0 && !(dateOf(d) && closedOn(place, dateOf(d)!)));
    if (day === undefined) continue;
    free[day]--;
    result.push({ place, day });
    while (pointer > 0 && pointer <= days && free[pointer] === 0) pointer++;
    if (pointer > days) pointer = free.findIndex(count => count > 0);
  }
  return result.sort((a, b) => a.day - b.day);
}
export function applySuggestions(trip: Trip, suggestions: Suggestion[]): Trip {
  return suggestions.reduce((next, { place, day }) => addStop(next, place, day), trip);
}

// ---- Stop times and reminders ----
export const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
/** "14:30" → "2:30 PM" in the device's clock style. */
export function formatTime(value: string) {
  if (!validTime(value)) return value;
  const [h, m] = value.split(':').map(Number);
  return new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}
/** Returns an error message for a stop's times, or ''. */
export function checkStopTimes(stop: Pick<Saved, 'depart' | 'leave'>) {
  if (stop.depart && !validTime(stop.depart) || stop.leave && !validTime(stop.leave)) return 'Choose valid times.';
  if (stop.depart && stop.leave && stop.leave <= stop.depart) return 'The time to leave must be after the time you head out.';
  return '';
}
/**
 * The moment a local "HH:MM" on a calendar date happens. With a UTC offset in minutes (the destination's),
 * the time is read in that zone; without one, in the device's time zone.
 */
export function momentOf(date: string, time: string, offset?: number) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, m] = time.split(':').map(Number);
  return offset === undefined ? new Date(y, mo - 1, d, h, m).getTime() : Date.UTC(y, mo - 1, d, h, m) - offset * 60000;
}
export type TripReminder = { key: string; at: number; title: string; body: string; tripId: string };
/**
 * Every reminder a trip needs: one when it is time to head out to a stop, and one when it is time to leave it
 * for the next stop that day. Only dated trips have reminders; past times are skipped.
 * `name` gives a stop's display name; `offset` the destination's UTC offset in minutes, when known.
 */
export function tripReminders(trip: Trip, tripName: string, name: (stop: Saved) => string | undefined,
  offset: number | undefined, now = Date.now()): TripReminder[] {
  if (!trip.start) return [];
  const result: TripReminder[] = [];
  for (let day = 1; day <= tripDays(trip); day++) {
    const date = addDays(trip.start, day - 1);
    const list = trip.stops.filter(stop => stop.day === day);
    list.forEach((stop, i) => {
      const here = name(stop) ?? 'your next stop';
      const next = list[i + 1];
      const nextName = next ? name(next) ?? 'your next stop' : undefined;
      // Leaving a stop early replaces its leave reminder and the next stop's head-out reminder.
      const leftBefore = i > 0 && list[i - 1].left !== undefined;
      if (stop.depart && validTime(stop.depart) && !leftBefore) result.push({
        key: trip.id + ':' + stop.id + ':depart', tripId: trip.id, at: momentOf(date, stop.depart, offset),
        title: 'Time to head out to ' + here,
        body: tripName + ' · Day ' + day + (stop.leave ? '. You planned to leave at ' + formatTime(stop.leave) + '.' : '.'),
      });
      if (stop.leave && validTime(stop.leave) && stop.left === undefined) result.push({
        key: trip.id + ':' + stop.id + ':leave', tripId: trip.id, at: momentOf(date, stop.leave, offset),
        title: nextName ? 'Time to leave for ' + nextName : 'Time to leave ' + here,
        body: tripName + ' · Day ' + day + (nextName ? '. Wrap up at ' + here + (next!.depart ? ' and head out by ' + formatTime(next!.depart) : '') + '.' :
          '. That was the last planned stop of the day.'),
      });
    });
  }
  return result.filter(r => r.at > now).sort((a, b) => a.at - b.at);
}
