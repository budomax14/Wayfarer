/**
 * A transit network described by GTFS (static schedule) and, optionally, GTFS Realtime feeds.
 *
 * Static data is downloaded once and kept in memory, refreshed daily. Realtime feeds are cached for a short time
 * and shared by every client, so many travelers watching the same stop cost one agency request per interval.
 * Nothing is estimated: a departure is either "live" (from a realtime feed) or "scheduled" (from the timetable).
 */
import { unzipSync, strFromU8 } from 'fflate';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;
const STATIC_TTL = 24 * 3600 * 1000;
const REALTIME_TTL = 20 * 1000;
const DAY = 86400;

/** Calls `onRow(fields)` for every data row; returns the header's column positions. */
function parseCsv(text, onRow) {
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  let header;
  let fields = [];
  let field = '';
  let quoted = false;
  for (; i <= n; i++) {
    const c = i < n ? text[i] : '\n';
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ',') { fields.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      fields.push(field); field = '';
      if (!header) header = Object.fromEntries(fields.map((name, index) => [name.trim(), index]));
      else if (fields.length > 1 || fields[0] !== '') onRow(fields);
      fields = [];
    } else field += c;
  }
  return header ?? {};
}
function table(files, name, columns, onRow) {
  const file = files[name];
  if (!file) return false;
  let index;
  // The header is parsed first, then rows are mapped by column name.
  const text = strFromU8(file);
  const firstLine = text.slice(0, text.search(/\r?\n/));
  const names = firstLine.replace(/^﻿/, '').split(',').map(s => s.trim().replace(/^"|"$/g, ''));
  index = Object.fromEntries(columns.map(c => [c, names.indexOf(c)]));
  parseCsv(text, fields => onRow(column => index[column] >= 0 ? fields[index[column]] ?? '' : ''));
  return true;
}
const seconds = (time) => {
  const m = /^(\d+):(\d\d):(\d\d)$/.exec(time?.trim() ?? '');
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : undefined;
};

/** Minutes east of UTC for a time zone at a moment. */
function zoneOffset(timeZone, date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}
/** The local calendar date (YYYYMMDD) in a time zone, `shift` days from now. */
function serviceDate(timeZone, shift = 0) {
  const d = new Date(Date.now() + shift * DAY * 1000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map(p => [p.type, p.value]));
  return parts.year + parts.month + parts.day;
}
/** GTFS times count from "noon minus 12 hours" of the service date, in the agency's time zone. */
function serviceStart(date, timeZone) {
  const noonUtc = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), 12);
  return noonUtc - zoneOffset(timeZone, new Date(noonUtc)) * 60000 - 12 * 3600 * 1000;
}
function text(translated) {
  const list = translated?.translation ?? [];
  return (list.find(t => !t.language || t.language.startsWith('en')) ?? list[0])?.text || undefined;
}
const number = (v) => v == null ? undefined : typeof v === 'number' ? v : typeof v.toNumber === 'function' ? v.toNumber() : Number(v);
const routeTypes = { 0: 'Tram', 1: 'Subway', 2: 'Train', 3: 'Bus', 4: 'Ferry', 5: 'Cable car', 6: 'Gondola', 7: 'Funicular', 11: 'Trolleybus', 12: 'Monorail' };
function routeMode(type) {
  const t = Number(type);
  if (routeTypes[t]) return routeTypes[t];
  // Extended route types (https://developers.google.com/transit/gtfs/reference/extended-route-types).
  if (t >= 100 && t < 200) return 'Train';
  if (t >= 400 && t < 500) return 'Subway';
  if (t >= 700 && t < 800) return 'Bus';
  if (t >= 900 && t < 1000) return 'Tram';
  if (t >= 1000 && t < 1300) return 'Ferry';
  return 'Transit';
}

export class GtfsNetwork {
  /**
   * @param config {id, name, region, bbox: [south, west, north, east], static: url, realtime: {trips?, vehicles?, alerts?: url | url[]},
   *   headers?: object, schedule?: boolean, timezone?: string}
   */
  constructor(config) {
    this.config = config;
    this.id = config.id;
    this.loaded = null;
    this.loading = null;
    this.realtime = new Map();
  }
  covers(point) {
    const [south, west, north, east] = this.config.bbox;
    return point.latitude >= south && point.latitude <= north && point.longitude >= west && point.longitude <= east;
  }
  get capabilities() {
    const rt = this.config.realtime ?? {};
    return { live: Boolean(rt.trips), vehicles: Boolean(rt.vehicles), alerts: Boolean(rt.alerts), schedule: this.config.schedule !== false };
  }

  async data() {
    if (this.loaded && Date.now() - this.loaded.at < STATIC_TTL) return this.loaded;
    if (!this.loading) {
      this.loading = this.load().then(result => { this.loaded = result; return result; })
        .finally(() => { this.loading = null; });
    }
    // Keep serving yesterday's copy while a refresh downloads.
    return this.loaded ?? this.loading;
  }
  async load() {
    const response = await fetch(this.config.static, { headers: this.config.headers, signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(this.id + ' static GTFS: HTTP ' + response.status);
    const wanted = new Set(['agency.txt', 'stops.txt', 'routes.txt', 'trips.txt', 'calendar.txt', 'calendar_dates.txt',
      ...(this.config.schedule === false ? [] : ['stop_times.txt'])]);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()), { filter: f => wanted.has(f.name.split('/').pop()) });
    for (const name of Object.keys(files)) {
      const short = name.split('/').pop();
      if (short !== name) { files[short] = files[name]; delete files[name]; }
    }
    let timezone = this.config.timezone;
    table(files, 'agency.txt', ['agency_timezone'], get => { timezone ??= get('agency_timezone') || undefined; });
    const stops = new Map();
    const children = new Map();
    table(files, 'stops.txt', ['stop_id', 'stop_name', 'stop_lat', 'stop_lon', 'parent_station', 'location_type', 'wheelchair_boarding', 'platform_code'], get => {
      const lat = Number(get('stop_lat')), lon = Number(get('stop_lon'));
      const stop = {
        id: get('stop_id'), name: get('stop_name'), point: Number.isFinite(lat) && Number.isFinite(lon) ? { latitude: lat, longitude: lon } : undefined,
        parent: get('parent_station') || undefined, type: Number(get('location_type') || 0),
        wheelchair: get('wheelchair_boarding') || undefined, platform: get('platform_code') || undefined, routes: new Set(),
      };
      stops.set(stop.id, stop);
      if (stop.parent) children.set(stop.parent, [...(children.get(stop.parent) ?? []), stop.id]);
    });
    const routes = new Map();
    table(files, 'routes.txt', ['route_id', 'route_short_name', 'route_long_name', 'route_color', 'route_text_color', 'route_type'], get => {
      routes.set(get('route_id'), {
        id: get('route_id'), short: get('route_short_name') || undefined, long: get('route_long_name') || undefined,
        color: /^[0-9a-f]{6}$/i.test(get('route_color')) ? '#' + get('route_color') : undefined,
        textColor: /^[0-9a-f]{6}$/i.test(get('route_text_color')) ? '#' + get('route_text_color') : undefined,
        mode: routeMode(get('route_type')),
      });
    });
    const trips = new Map();
    table(files, 'trips.txt', ['trip_id', 'route_id', 'service_id', 'trip_headsign', 'direction_id', 'wheelchair_accessible'], get => {
      trips.set(get('trip_id'), {
        route: get('route_id'), service: get('service_id'), headsign: get('trip_headsign') || undefined,
        wheelchair: get('wheelchair_accessible') || undefined,
      });
    });
    const calendar = new Map();
    table(files, 'calendar.txt', ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], get => {
      calendar.set(get('service_id'), {
        days: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(d => get(d) === '1'),
        start: get('start_date'), end: get('end_date'),
      });
    });
    const exceptions = new Map();
    table(files, 'calendar_dates.txt', ['service_id', 'date', 'exception_type'], get => {
      const map = exceptions.get(get('service_id')) ?? new Map();
      map.set(get('date'), get('exception_type'));
      exceptions.set(get('service_id'), map);
    });
    // Scheduled departures per stop: parallel arrays of seconds after service start and trip IDs.
    const times = new Map();
    table(files, 'stop_times.txt', ['trip_id', 'stop_id', 'departure_time', 'arrival_time'], get => {
      const t = seconds(get('departure_time')) ?? seconds(get('arrival_time'));
      if (t === undefined) return;
      const stopId = get('stop_id');
      let list = times.get(stopId);
      if (!list) times.set(stopId, list = { t: [], trip: [] });
      list.t.push(t); list.trip.push(get('trip_id'));
      const trip = trips.get(get('trip_id'));
      if (trip) stops.get(stopId)?.routes.add(trip.route);
    });
    // Without stop_times, a stop's routes are unknown until realtime data mentions them.
    for (const [parent, ids] of children) {
      const station = stops.get(parent);
      if (station) for (const id of ids) for (const r of stops.get(id)?.routes ?? []) station.routes.add(r);
    }
    return { at: Date.now(), timezone: timezone || 'UTC', stops, children, routes, trips, calendar, exceptions, times };
  }

  activeOn(data, service, date) {
    const exception = data.exceptions.get(service)?.get(date);
    if (exception === '1') return true;
    if (exception === '2') return false;
    const c = data.calendar.get(service);
    if (!c || date < c.start || date > c.end) return false;
    const day = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))).getUTCDay();
    return c.days[day];
  }

  /** A decoded realtime feed, shared by all clients for a short time. */
  async feed(kind) {
    const urls = [].concat(this.config.realtime?.[kind] ?? []);
    if (!urls.length) return null;
    const cached = this.realtime.get(kind);
    if (cached && Date.now() - cached.at < REALTIME_TTL) return cached;
    if (cached?.pending) return cached.pending;
    const pending = Promise.all(urls.map(async url => {
      const response = await fetch(url, { headers: this.config.headers, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(this.id + ' realtime ' + kind + ': HTTP ' + response.status);
      return FeedMessage.decode(new Uint8Array(await response.arrayBuffer()));
    })).then(messages => {
      const result = {
        at: Date.now(), timestamp: Math.max(...messages.map(m => number(m.header?.timestamp) ?? 0)) * 1000 || Date.now(),
        entities: messages.flatMap(m => m.entity ?? []),
      };
      this.realtime.set(kind, result);
      return result;
    }).catch(error => {
      // Keep the previous copy for one more interval, and say how old it is.
      this.realtime.set(kind, cached ? { ...cached, pending: undefined } : { at: Date.now() - REALTIME_TTL / 2, timestamp: 0, entities: [], error: true });
      console.warn(error.message);
      if (cached) return cached;
      throw error;
    });
    this.realtime.set(kind, { ...(cached ?? { at: 0, entities: [] }), pending });
    return pending;
  }

  stopOut(data, stop, origin, distanceKm) {
    const lines = [...stop.routes].map(id => this.line(data, id)).filter(Boolean)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));
    const modes = [...new Set(lines.map(l => l.mode))];
    return {
      id: 'gtfs:' + this.id + ':' + stop.id, provider: this.id, providerName: this.config.name, title: stop.name, point: stop.point,
      modes: modes.length ? modes : ['Transit'], lines: lines.slice(0, 30),
      wheelchair: stop.wheelchair === '1' ? 'yes' : stop.wheelchair === '2' ? 'no' : undefined,
      distanceKm: origin ? distanceKm(origin, stop.point) : undefined, capabilities: this.capabilities,
    };
  }
  line(data, routeId) {
    const r = data.routes.get(routeId);
    if (!r) return routeId ? { id: routeId, name: routeId, mode: 'Transit' } : undefined;
    return { id: r.id, name: r.short || r.long || r.id, long: r.short ? r.long : undefined, color: r.color, textColor: r.textColor, mode: r.mode };
  }

  /** Stations and stops near a point. Platforms are folded into their station. */
  async nearby(origin, radiusKm, distanceKm, limit = 60) {
    const data = await this.data();
    const found = [];
    for (const stop of data.stops.values()) {
      if (!stop.point || (stop.parent && data.stops.has(stop.parent)) || stop.type > 1) continue;
      const d = distanceKm(origin, stop.point);
      if (d <= radiusKm) found.push([d, stop]);
    }
    return found.sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, stop]) => this.stopOut(data, stop, origin, distanceKm));
  }

  /** Upcoming departures at a stop (and its platforms): realtime first, then the timetable for trips with no prediction. */
  async departures(stopId) {
    const data = await this.data();
    const stop = data.stops.get(stopId);
    if (!stop) return null;
    const ids = new Set([stopId, ...(data.children.get(stopId) ?? [])]);
    const now = Date.now();
    const horizon = now + 3 * 3600 * 1000;
    const list = [];
    const covered = new Set();
    let live = null;
    let liveError = false;
    if (this.config.realtime?.trips) {
      try { live = await this.feed('trips'); } catch { liveError = true; }
    }
    for (const entity of live?.entities ?? []) {
      const tu = entity.tripUpdate;
      if (!tu?.trip) continue;
      const tripId = tu.trip.tripId;
      const canceled = tu.trip.scheduleRelationship === 3;
      const updates = tu.stopTimeUpdate ?? [];
      const last = updates[updates.length - 1];
      for (const u of updates) {
        if (!ids.has(u.stopId)) continue;
        const time = (number(u.departure?.time) || number(u.arrival?.time)) * 1000;
        if (!time || time < now - 60000 || time > horizon) continue;
        const trip = data.trips.get(tripId);
        const routeId = tu.trip.routeId || trip?.route;
        covered.add(tripId);
        const platformStop = data.stops.get(u.stopId);
        list.push({
          time, live: true, tripId, line: this.line(data, routeId),
          headsign: trip?.headsign || data.stops.get(last?.stopId)?.name,
          delay: number(u.departure?.delay) ?? number(u.arrival?.delay),
          canceled: canceled || u.scheduleRelationship === 1,
          platform: platformStop?.platform, wheelchair: trip?.wheelchair === '1' ? 'yes' : trip?.wheelchair === '2' ? 'no' : undefined,
        });
      }
    }
    const firstLast = new Map();
    if (this.config.schedule !== false) {
      // Yesterday's service can run past midnight, so check both service days.
      for (const shift of [-1, 0, 1]) {
        const date = serviceDate(data.timezone, shift);
        const start = serviceStart(date, data.timezone);
        for (const id of ids) {
          const sched = data.times.get(id);
          if (!sched) continue;
          for (let k = 0; k < sched.t.length; k++) {
            const trip = data.trips.get(sched.trip[k]);
            if (!trip || !this.activeOn(data, trip.service, date)) continue;
            const time = start + sched.t[k] * 1000;
            if (shift === 0) {
              const fl = firstLast.get(trip.route) ?? { first: Infinity, last: -Infinity };
              fl.first = Math.min(fl.first, time); fl.last = Math.max(fl.last, time);
              firstLast.set(trip.route, fl);
            }
            if (time < now - 60000 || time > horizon || covered.has(sched.trip[k])) continue;
            list.push({
              time, live: false, tripId: sched.trip[k], line: this.line(data, trip.route), headsign: trip.headsign,
              platform: data.stops.get(id)?.platform, wheelchair: trip.wheelchair === '1' ? 'yes' : trip.wheelchair === '2' ? 'no' : undefined,
            });
          }
        }
      }
    }
    list.sort((a, b) => a.time - b.time);
    return {
      stop: this.stopOut(data, stop), departures: list.slice(0, 40),
      firstLast: [...firstLast].map(([route, fl]) => ({ line: this.line(data, route), first: fl.first, last: fl.last })),
      updated: live ? live.timestamp : undefined, liveError,
      timezone: data.timezone,
    };
  }

  /** The remaining stops of a trip with predicted times, and the vehicle's position when the agency publishes it. */
  async trip(tripId) {
    const data = await this.data();
    const live = this.config.realtime?.trips ? await this.feed('trips').catch(() => null) : null;
    const tu = live?.entities.find(e => e.tripUpdate?.trip?.tripId === tripId)?.tripUpdate;
    const now = Date.now();
    const stops = (tu?.stopTimeUpdate ?? []).map(u => {
      const s = data.stops.get(u.stopId);
      return {
        id: u.stopId, title: s?.name ?? u.stopId, point: s?.point,
        time: ((number(u.arrival?.time) || number(u.departure?.time)) ?? 0) * 1000 || undefined,
        delay: number(u.arrival?.delay) ?? number(u.departure?.delay), skipped: u.scheduleRelationship === 1,
      };
    }).filter(s => !s.time || s.time >= now - 60000);
    const vehicle = (await this.vehicles()).find(v => v.tripId === tripId);
    const trip = data.trips.get(tripId);
    return {
      line: this.line(data, tu?.trip?.routeId || trip?.route), headsign: trip?.headsign ?? stops[stops.length - 1]?.title,
      stops, vehicle, live: Boolean(tu), updated: live?.timestamp,
    };
  }

  async vehicles(routeId) {
    if (!this.config.realtime?.vehicles) return [];
    const data = await this.data();
    const feed = await this.feed('vehicles').catch(() => null);
    return (feed?.entities ?? []).map(e => e.vehicle).filter(v => v?.position && (!routeId || v.trip?.routeId === routeId)).slice(0, 500).map(v => ({
      id: v.vehicle?.id || v.vehicle?.label, label: v.vehicle?.label || undefined, tripId: v.trip?.tripId,
      line: this.line(data, v.trip?.routeId), point: { latitude: v.position.latitude, longitude: v.position.longitude },
      bearing: v.position.bearing ?? undefined, updated: (number(v.timestamp) ?? 0) * 1000 || feed.timestamp,
    }));
  }

  /** Active service alerts, optionally only those for some routes (by ID or name) or stops. */
  async alerts({ lines = [], stops = [] } = {}) {
    if (!this.config.realtime?.alerts) return [];
    const data = await this.data();
    const feed = await this.feed('alerts').catch(() => null);
    const now = Date.now();
    const names = new Set(lines.map(l => String(l).toLowerCase()));
    const routeMatches = (routeId) => {
      if (!lines.length) return true;
      const r = data.routes.get(routeId);
      return names.has(String(routeId).toLowerCase()) || (r && (names.has(String(r.short).toLowerCase()) || names.has(String(r.long).toLowerCase())));
    };
    const stopSet = new Set(stops.flatMap(id => [id, ...(data.children.get(id) ?? [])]));
    const out = [];
    for (const e of feed?.entities ?? []) {
      const a = e.alert;
      if (!a) continue;
      const periods = a.activePeriod ?? [];
      if (periods.length && !periods.some(p => (!number(p.start) || number(p.start) * 1000 <= now) && (!number(p.end) || number(p.end) * 1000 >= now))) continue;
      const informed = a.informedEntity ?? [];
      const routeIds = [...new Set(informed.map(i => i.routeId || i.trip?.routeId).filter(Boolean))];
      const relevant = (!lines.length && !stops.length) || routeIds.some(routeMatches) || informed.some(i => i.stopId && stopSet.has(i.stopId));
      if (!relevant) continue;
      out.push({
        id: this.id + ':' + e.id, provider: this.config.name, title: text(a.headerText) ?? 'Service alert', detail: text(a.descriptionText),
        lines: routeIds.map(id => this.line(data, id)).filter(Boolean),
        effect: ['', 'No service', 'Reduced service', 'Significant delays', 'Detour', 'Additional service', 'Modified service', 'Other effect',
          'Unknown effect', 'Stop moved', 'No effect', 'Accessibility issue'][a.effect ?? 0] || undefined,
        url: text(a.url),
      });
    }
    return out.slice(0, 50);
  }
}
