/**
 * Transportation: a registry of providers chosen by the traveler's location.
 *
 * - Official networks: Transport for London (built in) and any GTFS / GTFS Realtime network listed in
 *   server/transit-networks.json (see transit-networks.example.json). These give live or scheduled departures.
 * - Google Places (New): stops, stations, ferry terminals and car rental agencies anywhere in the world.
 * - Google Routes API: the route planner (walking, cycling, driving and public transit).
 * - Car rental availability: authorized partner adapters in rentals.mjs (none are configured by default).
 */
import { existsSync, readFileSync } from 'node:fs';
import { GtfsNetwork } from './gtfs.mjs';
import { tfl } from './tfl.mjs';
import { rentalAdapters } from './rentals.mjs';

const networksFile = process.env.TRANSIT_NETWORKS_FILE || new URL('./transit-networks.json', import.meta.url).pathname;

/** Replaces "$NAME" with the environment variable NAME, so keys stay out of the config file. */
function withEnv(value) {
  if (typeof value === 'string') return value.replace(/\$([A-Z][A-Z0-9_]*)/g, (_, name) => process.env[name] ?? '');
  if (Array.isArray(value)) return value.map(withEnv);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withEnv(v)]));
  return value;
}
function loadNetworks() {
  if (!existsSync(networksFile)) return [];
  try {
    const list = JSON.parse(readFileSync(networksFile, 'utf8'));
    return (Array.isArray(list) ? list : []).filter(n => n && n.enabled !== false && n.static && Array.isArray(n.bbox))
      .map(n => new GtfsNetwork(withEnv(n)));
  } catch (error) {
    console.warn('Could not read ' + networksFile + ': ' + error.message);
    return [];
  }
}

const googleStopTypes = {
  Bus: ['bus_stop', 'bus_station'], Subway: ['subway_station'], Train: ['train_station'], Tram: ['light_rail_station'],
  Ferry: ['ferry_terminal'],
};
const stopModes = Object.keys(googleStopTypes);
const vehicleModes = {
  BUS: 'Bus', INTERCITY_BUS: 'Bus', TROLLEYBUS: 'Bus', SHARE_TAXI: 'Bus', SUBWAY: 'Subway', METRO_RAIL: 'Subway',
  RAIL: 'Train', HEAVY_RAIL: 'Train', COMMUTER_TRAIN: 'Train', HIGH_SPEED_TRAIN: 'Train', LONG_DISTANCE_TRAIN: 'Train',
  TRAM: 'Tram', MONORAIL: 'Tram', FERRY: 'Ferry', CABLE_CAR: 'Cable car', GONDOLA_LIFT: 'Cable car', FUNICULAR: 'Cable car',
};
const rentalFields = 'id,displayName,formattedAddress,location,googleMapsUri,photos,primaryTypeDisplayName,businessStatus,rating,' +
  'userRatingCount,currentOpeningHours,regularOpeningHours,utcOffsetMinutes,nationalPhoneNumber,internationalPhoneNumber,websiteUri';
const routeFields = 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.travelAdvisory.transitFare,' +
  'routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.distanceMeters,routes.legs.steps.transitDetails,' +
  'routes.legs.steps.navigationInstruction.instructions';

export function createTransit({ key, fail, location, googleRaw, distanceKm, cleanPlace, limiter, clientAddress, searchLimit }) {
  const networks = loadNetworks();
  const providers = [tfl, ...networks];
  const byId = new Map(providers.map(p => [p.id, p]));
  const planLimit = limiter(Number(process.env.RATE_LIMIT_PLANS_PER_CLIENT || 10), Number(process.env.RATE_LIMIT_PLANS_TOTAL || 60));
  const liveLimit = limiter(Number(process.env.RATE_LIMIT_LIVE_PER_CLIENT || 60), Number(process.env.RATE_LIMIT_LIVE_TOTAL || 600));
  if (networks.length) console.log('Transit networks: ' + networks.map(n => n.id).join(', '));
  // Warm the static timetables so the first traveler doesn't wait for the download.
  for (const n of networks) n.data().catch(error => console.warn(error.message));

  const radiusKm = (miles) => {
    if (!Number.isFinite(miles) || miles <= 0 || miles > 25) throw fail(400, 'Choose a search radius.');
    return miles * 1.609344;
  };
  const providerInfo = (p) => ({ id: p.id, name: p.id === 'tfl' ? tfl.name : p.config.name, region: p.config?.region, ...(p.capabilities) });
  function parseStopId(id) {
    if (typeof id !== 'string' || id.length > 300) throw fail(400, 'Invalid stop.');
    const [kind, ...rest] = id.split(':');
    if (kind === 'tfl') return { provider: tfl, stop: rest.join(':') };
    if (kind === 'gtfs') return { provider: byId.get(rest[0]), stop: rest.slice(1).join(':') };
    throw fail(400, 'This stop has no departure information.');
  }

  async function googleStops(origin, km, modes) {
    const radius = Math.min(50000, km * 1000);
    const results = await Promise.allSettled(modes.map(mode => googleRaw(':searchNearby',
      'places.id,places.displayName,places.formattedAddress,places.location,places.googleMapsUri,places.types,places.accessibilityOptions', {
        includedTypes: googleStopTypes[mode], maxResultCount: 20, rankPreference: 'DISTANCE',
        locationRestriction: { circle: { center: origin, radius } },
      }).then(r => (r.places ?? []).filter(p => p.location).map(p => ({
        id: 'google:' + p.id, googleId: p.id, provider: 'google', providerName: 'Google Maps', title: p.displayName?.text ?? p.formattedAddress,
        address: p.formattedAddress, point: p.location, map: p.googleMapsUri,
        modes: stopModes.filter(m => googleStopTypes[m].some(t => p.types?.includes(t))),
        wheelchair: p.accessibilityOptions?.wheelchairAccessibleEntrance === true ? 'yes' : p.accessibilityOptions?.wheelchairAccessibleEntrance === false ? 'no' : undefined,
        distanceKm: distanceKm(origin, p.location), capabilities: { live: false, vehicles: false, alerts: false, schedule: false },
      })))));
    if (results.every(r => r.status === 'rejected')) throw results[0].reason;
    const seen = new Set();
    return results.flatMap(r => r.status === 'fulfilled' ? r.value : []).filter(s => !seen.has(s.id) && seen.add(s.id));
  }

  /** Stops and stations from official networks first, then Google stops that aren't the same place. */
  async function nearby(input) {
    const origin = location(input.point);
    const km = radiusKm(input.radius);
    const modes = input.mode === undefined || input.mode === 'All' ? stopModes : stopModes.includes(input.mode) ? [input.mode] : null;
    if (!modes) throw fail(400, 'Choose a transport type.');
    const local = providers.filter(p => p.covers(origin));
    const official = await Promise.allSettled(local.map(p => p.nearby(origin, km, distanceKm)));
    const stops = official.flatMap(r => r.status === 'fulfilled' ? r.value : [])
      .filter(s => s.point && (modes.length > 1 || s.modes.includes(modes[0])));
    const unavailable = local.filter((_, i) => official[i].status === 'rejected').map(p => providerInfo(p).name);
    let google = [];
    if (key) {
      try { google = await googleStops(origin, km, modes); } catch (error) { if (!stops.length) throw error; }
    }
    const extra = google.filter(g => !stops.some(s => distanceKm(s.point, g.point) < 0.08));
    return {
      stops: [...stops, ...extra].sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 150),
      providers: local.map(providerInfo), unavailable,
    };
  }

  async function departures(input) {
    const { provider, stop } = parseStopId(input.stop);
    if (!provider) throw fail(404, 'This transit network is no longer configured.');
    const result = await provider.departures(stop);
    if (!result) throw fail(404, 'This stop was not found in the agency’s data.');
    const lines = result.stop.lines?.map(l => l.id) ?? [];
    const alerts = result.alerts ?? (provider.capabilities.alerts ? await provider.alerts({ lines, stops: [stop] }).catch(() => []) : []);
    return { ...result, alerts, provider: providerInfo(provider), now: Date.now() };
  }
  async function trip(input) {
    const p = byId.get(input.provider);
    if (!p || typeof input.trip !== 'string' || input.trip.length > 200) throw fail(400, 'Invalid trip.');
    const result = await p.trip(input.trip);
    if (!result) throw fail(404, 'This vehicle is no longer reporting.');
    return { ...result, now: Date.now() };
  }
  async function vehicles(input) {
    const p = byId.get(input.provider);
    if (!p) throw fail(400, 'Invalid network.');
    if (input.route !== undefined && (typeof input.route !== 'string' || input.route.length > 100)) throw fail(400, 'Invalid route.');
    return { vehicles: await p.vehicles(input.route), now: Date.now() };
  }
  /** Service alerts near a point, optionally only for some line names (e.g. those of a saved route). */
  async function alerts(input) {
    const origin = location(input.point);
    const lines = Array.isArray(input.lines) ? input.lines.filter(l => typeof l === 'string' && l.length <= 60).slice(0, 30) : [];
    const local = providers.filter(p => p.covers(origin) && p.capabilities.alerts);
    const results = await Promise.allSettled(local.map(p => p.alerts({ lines })));
    return {
      alerts: results.flatMap(r => r.status === 'fulfilled' ? r.value : []),
      providers: local.map(providerInfo), checked: Date.now(),
    };
  }

  // ---- Route planner (Google Routes API) ----
  async function computeRoutes(body) {
    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': routeFields },
      body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
    });
    if (response.status === 403) throw fail(503, 'Route planning needs the Routes API enabled for the server key.');
    if (!response.ok) {
      console.warn('Routes response:', response.status);
      return [];
    }
    return (await response.json()).routes ?? [];
  }
  const secs = (d) => typeof d === 'string' ? Math.round(parseFloat(d)) || 0 : 0;
  function option(route, travelMode, label) {
    const steps = (route.legs ?? []).flatMap(l => l.steps ?? []).map(s => {
      const t = s.transitDetails;
      const vehicle = t?.transitLine?.vehicle?.type;
      return {
        mode: s.travelMode === 'TRANSIT' ? vehicleModes[vehicle] ?? 'Transit' : s.travelMode === 'WALK' ? 'Walk' : s.travelMode === 'BICYCLE' ? 'Cycle' : 'Drive',
        seconds: secs(s.staticDuration), meters: s.distanceMeters ?? 0, instruction: s.navigationInstruction?.instructions,
        ...(t ? {
          line: {
            name: t.transitLine?.nameShort || t.transitLine?.name, long: t.transitLine?.nameShort ? t.transitLine?.name : undefined,
            color: t.transitLine?.color, textColor: t.transitLine?.textColor, vehicle: t.transitLine?.vehicle?.name?.text,
            agency: t.transitLine?.agencies?.[0]?.name, agencyUrl: t.transitLine?.agencies?.[0]?.uri,
          },
          from: t.stopDetails?.departureStop?.name, to: t.stopDetails?.arrivalStop?.name,
          departure: t.stopDetails?.departureTime, arrival: t.stopDetails?.arrivalTime, headsign: t.headsign, stops: t.stopCount,
        } : {}),
      };
    });
    // Consecutive walking or driving steps are merged into one segment.
    const merged = [];
    for (const s of steps) {
      const last = merged[merged.length - 1];
      if (last && !s.line && !last.line && last.mode === s.mode) { last.seconds += s.seconds; last.meters += s.meters; } else merged.push({ ...s });
    }
    const transit = merged.filter(s => s.line);
    const walk = merged.filter(s => s.mode === 'Walk');
    const classes = [...new Set(transit.map(s => s.mode))];
    const longest = transit.reduce((a, b) => (b.seconds > (a?.seconds ?? -1) ? b : a), undefined);
    const fare = route.travelAdvisory?.transitFare;
    const duration = secs(route.duration);
    let leave;
    if (transit.length && transit[0].departure) {
      const before = merged.slice(0, merged.indexOf(transit[0])).reduce((sum, s) => sum + s.seconds, 0);
      leave = Date.parse(transit[0].departure) - before * 1000;
    }
    return {
      mode: label ?? (travelMode === 'TRANSIT' ? (classes.length === 1 ? classes[0] : longest?.mode ?? 'Transit') : travelMode === 'WALK' ? 'Walk' : travelMode === 'BICYCLE' ? 'Cycle' : 'Drive'),
      modes: classes, seconds: duration, meters: route.distanceMeters ?? 0, transfers: Math.max(0, transit.length - 1),
      walkSeconds: walk.reduce((sum, s) => sum + s.seconds, 0), walkMeters: walk.reduce((sum, s) => sum + s.meters, 0),
      fare: fare?.currencyCode ? { currency: fare.currencyCode, amount: Number(fare.units ?? 0) + (fare.nanos ?? 0) / 1e9 } : undefined,
      leave: Number.isFinite(leave) ? leave : undefined, arrive: Number.isFinite(leave) ? leave + duration * 1000 : undefined,
      polyline: route.polyline?.encodedPolyline, steps: merged,
      // Google's transit times come from agency schedules and, where Google has it, live data. They are not labeled live here.
      source: travelMode === 'TRANSIT' ? 'Google transit schedules' : 'Google Maps',
    };
  }
  async function plan(input) {
    if (!key) throw fail(503, 'Live Places is not configured.');
    const origin = location(input.origin), destination = location(input.destination);
    const km = distanceKm(origin, destination);
    if (km < 0.02) throw fail(400, 'Choose a destination farther from your starting point.');
    let departureTime;
    if (input.departAt !== undefined) {
      const t = Date.parse(input.departAt);
      if (!Number.isFinite(t) || t < Date.now() - 60000 || t > Date.now() + 100 * 86400000) throw fail(400, 'Choose a departure time from now on.');
      departureTime = new Date(Math.max(t, Date.now())).toISOString();
    }
    const base = { origin: { location: { latLng: origin } }, destination: { location: { latLng: destination } } };
    const transitBody = (modes) => ({
      ...base, travelMode: 'TRANSIT', computeAlternativeRoutes: true, ...(departureTime ? { departureTime } : {}),
      ...(modes ? { transitPreferences: { allowedTravelModes: modes } } : {}),
    });
    // Saved-route checks only need public transit (one Routes request instead of seven).
    const jobs = input.only === 'transit' ? [['TRANSIT', transitBody()]] : [
      ['DRIVE', { ...base, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' }],
      ['TRANSIT', transitBody()],
      ['TRANSIT', transitBody(['BUS'])],
      ['TRANSIT', transitBody(['SUBWAY'])],
      ['TRANSIT', transitBody(['TRAIN', 'RAIL', 'LIGHT_RAIL'])],
      ...(km <= 25 ? [['WALK', { ...base, travelMode: 'WALK' }]] : []),
      ...(km <= 80 ? [['BICYCLE', { ...base, travelMode: 'BICYCLE' }]] : []),
    ];
    const results = await Promise.allSettled(jobs.map(([, body]) => computeRoutes(body)));
    const refused = results.find(r => r.status === 'rejected' && r.reason?.status === 503);
    if (refused && results.every(r => r.status === 'rejected')) throw refused.reason;
    const options = [];
    const seen = new Set();
    results.forEach((r, i) => {
      if (r.status !== 'fulfilled') return;
      for (const route of r.value) {
        const o = option(route, jobs[i][0]);
        const signature = o.mode + '|' + o.steps.map(s => s.line ? s.line.name + '@' + s.departure : s.mode).join('>') + '|' + o.seconds;
        if (seen.has(signature)) continue;
        seen.add(signature);
        options.push(o);
      }
    });
    const drive = options.find(o => o.mode === 'Drive');
    if (drive) options.push({ ...drive, mode: 'Car rental', source: 'Google Maps (driving time only)' });
    return { options, planned: Date.now() };
  }

  // ---- Car rentals ----
  async function rentals(input) {
    const origin = location(input.point);
    const km = radiusKm(input.radius);
    const token = input.pageToken;
    if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2000)) throw fail(400, 'Invalid page.');
    const lat = km / 111.32, lng = km / (111.32 * Math.max(0.2, Math.cos(origin.latitude * Math.PI / 180)));
    const result = await googleRaw(':searchText', rentalFields.split(',').map(f => 'places.' + f).join(',') + ',nextPageToken', {
      textQuery: 'car rental', includedType: 'car_rental', strictTypeFiltering: true, pageSize: 20,
      locationRestriction: { rectangle: {
        low: { latitude: Math.max(-90, origin.latitude - lat), longitude: origin.longitude - lng },
        high: { latitude: Math.min(90, origin.latitude + lat), longitude: origin.longitude + lng },
      } },
      ...(token ? { pageToken: token } : {}),
    });
    const places = (result.places ?? []).filter(p => p.location && p.businessStatus !== 'CLOSED_PERMANENTLY').map(cleanPlace)
      .filter(p => distanceKm(origin, p.point) <= km);
    return { places, pageToken: result.nextPageToken ?? null };
  }
  async function rentalOffers(input) {
    if (!rentalAdapters.length) return { configured: false, offers: [] };
    const location_ = location(input.point);
    const from = Date.parse(input.pickup), to = Date.parse(input.dropoff);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw fail(400, 'Choose pickup and return dates.');
    const results = await Promise.allSettled(rentalAdapters.map(a => a.search({ point: location_, pickup: input.pickup, dropoff: input.dropoff })));
    return { configured: true, offers: results.flatMap(r => r.status === 'fulfilled' ? r.value : []), providers: rentalAdapters.map(a => a.name) };
  }

  /** Returns a handler result, or undefined when the path isn't a transportation endpoint. */
  return async function handle(path, req, read) {
    if (req.method === 'GET' && path === '/transit/providers') {
      return { providers: providers.map(providerInfo), rentals: rentalAdapters.map(a => a.name) };
    }
    if (req.method !== 'POST') return undefined;
    const live = ['/transit/departures', '/transit/trip', '/transit/vehicles', '/transit/alerts'];
    if (live.includes(path)) {
      if (!liveLimit(clientAddress(req))) throw fail(429, 'Too many live updates. Try again in a minute.');
      const input = await read(req);
      if (path === '/transit/departures') return departures(input);
      if (path === '/transit/trip') return trip(input);
      if (path === '/transit/vehicles') return vehicles(input);
      return alerts(input);
    }
    if (path === '/transit/plan') {
      if (!planLimit(clientAddress(req))) throw fail(429, 'Too many route searches. Try again in a minute.');
      return plan(await read(req));
    }
    if (path === '/transit/nearby' || path === '/rentals' || path === '/rentals/offers') {
      // These call Google Places or rental partners, so they share the search budget.
      if (!searchLimit(clientAddress(req))) throw fail(429, 'Too many searches. Try again in a minute.');
      const input = await read(req);
      if (path === '/transit/nearby') return nearby(input);
      if (path === '/rentals') return rentals(input);
      return rentalOffers(input);
    }
    return undefined;
  };
}
