import http from 'node:http';
import { createTransit } from './transit.mjs';
import { createEvents } from './events.mjs';

const key = process.env.GOOGLE_PLACES_KEY;
const port = Number(process.env.PORT || 8787);
const base = 'https://places.googleapis.com/v1/places';
// `photos` is in the same billing tier as the other core fields, so asking for it adds no Places cost.
// Each image is billed separately (Place Photos) and only when the app actually displays it.
const basic = 'id,displayName,formattedAddress,location,googleMapsUri';
const core = basic + ',photos';
const details = core + ',rating,userRatingCount,currentOpeningHours,regularOpeningHours,utcOffsetMinutes,websiteUri,businessStatus,types';
const mask = (fields) => fields.split(',').map(field => 'places.' + field).join(',');
const attractionTypes = {
  Attractions: 'tourist_attraction', Museums: 'museum', Food: 'restaurant', Outdoors: 'park',
};
const searchWords = {
  Attractions: 'tourist attractions', Museums: 'museums', Food: 'restaurants', Outdoors: 'parks',
};
// "Show more" walks a 3 x 3 grid of 4 km squares around the destination (about 12 km across),
// center first. Google returns at most 60 places per square, so the grid finds far more than one search.
const TILE_KM = 4;
const tiles = [[0, 0], [0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const wrap = (lng) => ((lng + 540) % 360) - 180;
const clampLat = (lat) => Math.max(-90, Math.min(90, lat));
function tileBox(center, index) {
  const [row, col] = tiles[index];
  const latStep = TILE_KM / 111.32;
  const lngStep = TILE_KM / (111.32 * Math.max(0.2, Math.cos(center.latitude * Math.PI / 180)));
  const lat = center.latitude + row * latStep;
  const lng = center.longitude + col * lngStep;
  return {
    low: { latitude: clampLat(lat - latStep / 2), longitude: wrap(lng - lngStep / 2) },
    high: { latitude: clampLat(lat + latStep / 2), longitude: wrap(lng + lngStep / 2) },
  };
}
const transportTypes = {
  Bus: ['bus_stop', 'bus_station'], Train: ['train_station', 'subway_station', 'light_rail_station'],
  'Car rental': ['car_rental'],
};
// Rate limits are per process and reset every minute. For production, also limit at your gateway.
const perClient = Number(process.env.RATE_LIMIT_PER_CLIENT || 40);
const perProcess = Number(process.env.RATE_LIMIT_TOTAL || 180);
// Set TRUST_PROXY=1 only when the server sits behind exactly one proxy or load balancer that sets X-Forwarded-For.
const trustProxy = process.env.TRUST_PROXY === '1';
// Photos get their own, larger budget: a gallery shows several images, each one a single request.
const photosPerClient = Number(process.env.RATE_LIMIT_PHOTOS_PER_CLIENT || 120);
const photosPerProcess = Number(process.env.RATE_LIMIT_PHOTOS_TOTAL || 600);

/** A per-minute counter per client address and for the whole process. */
function limiter(perClientMax, perProcessMax) {
  const queries = new Map();
  let windowStart = Date.now();
  let total = 0;
  return (ip) => {
    const now = Date.now();
    if (now - windowStart >= 60000) {
      queries.clear();
      windowStart = now;
      total = 0;
    }
    const count = queries.get(ip) ?? 0;
    if (count >= perClientMax || total >= perProcessMax) return false;
    queries.set(ip, count + 1);
    total++;
    return true;
  };
}
const limit = limiter(perClient, perProcess);
const photoLimit = limiter(photosPerClient, photosPerProcess);

function clientAddress(req) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const hops = typeof forwarded === 'string' ? forwarded.split(',').map(hop => hop.trim()).filter(Boolean) : [];
    // The last entry is the one added by the trusted proxy; earlier entries can be set by the client.
    if (hops.length) return hops[hops.length - 1];
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

/**
 * Up to 10 photo references with the attributions Google requires to be shown with each photo.
 * Only the reference is sent; the image itself is fetched through /photo when the app displays it.
 */
function photos(list) {
  return (Array.isArray(list) ? list : []).filter(ph => typeof ph?.name === 'string').slice(0, 10).map(ph => ({
    name: ph.name, width: ph.widthPx, height: ph.heightPx,
    authors: (ph.authorAttributions ?? []).filter(a => a?.displayName)
      .map(a => ({ name: a.displayName, uri: typeof a.uri === 'string' && a.uri.startsWith('https://') ? a.uri : undefined })),
  }));
}

const timeOf = (point) => point && Number.isInteger(point.day) ? { day: point.day, hour: point.hour ?? 0, minute: point.minute ?? 0 } : undefined;
function openingPeriods(list) {
  if (!Array.isArray(list)) return undefined;
  return list.map(period => ({ open: timeOf(period?.open), close: timeOf(period?.close) })).filter(period => period.open);
}

function clean(p) {
  return {
    id: p.id, title: p.displayName?.text || p.formattedAddress, address: p.formattedAddress,
    point: p.location, rating: p.rating, reviews: p.userRatingCount,
    open: p.currentOpeningHours?.openNow, close: p.currentOpeningHours?.nextCloseTime,
    hours: p.regularOpeningHours?.weekdayDescriptions, offset: p.utcOffsetMinutes,
    // Structured hours (day 0 = Sunday, local time), used by the app to check a plan against closing times.
    periods: openingPeriods(p.regularOpeningHours?.periods),
    map: p.googleMapsUri, website: p.websiteUri, status: p.businessStatus, photos: photos(p.photos),
    // Place types (Essentials tier, no extra cost); the app uses them to guess whether a ticket is needed.
    types: Array.isArray(p.types) ? p.types.slice(0, 20) : undefined,
  };
}

// Image widths the app asks for. Snapping keeps requests predictable; Google accepts up to 4800.
const photoWidths = [320, 800, 1200, 1600];
const photoPath = /^\/photo\/(places\/[A-Za-z0-9_-]{1,300}\/photos\/[A-Za-z0-9_-]{1,1500})$/;
const REDIRECT = Symbol('redirect');
/**
 * Resolves a photo reference to Google's short-lived image URL, which does not contain the API key.
 * Nothing is stored: Google's terms don't allow caching photo content or photo references.
 */
async function photoRedirect(name, requested) {
  if (!key) throw fail(503, 'Live Places is not configured.');
  const width = photoWidths.find(w => w >= requested) ?? photoWidths[photoWidths.length - 1];
  const url = 'https://places.googleapis.com/v1/' + name + '/media?maxWidthPx=' + width + '&skipHttpRedirect=true';
  const response = await fetch(url, { headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(9000) });
  if (!response.ok) {
    // Photo references expire; the app shows its fallback and refreshes the place on the next visit.
    if (response.status === 400 || response.status === 404) throw fail(404, 'This photo is no longer available.');
    console.warn('Place Photos response:', response.status);
    throw fail(502, 'Photos are temporarily unavailable.');
  }
  const { photoUri } = await response.json();
  if (typeof photoUri !== 'string' || !photoUri.startsWith('https://')) throw fail(502, 'Photos are temporarily unavailable.');
  return { [REDIRECT]: photoUri };
}

async function google(path, fields, body) {
  const result = await googleRaw(path, fields, body);
  if (body) return (result.places ?? []).filter(p => p.location).map(clean);
  if (!result.location) throw fail(404, 'This place is no longer available.');
  return clean(result);
}

async function googleRaw(path, fields, body) {
  if (!key) throw fail(503, 'Live Places is not configured.');
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    if (response.status === 404) throw fail(404, 'This place is no longer available.');
    console.warn('Places response:', response.status);
    throw Object.assign(fail(502, 'The Places service is temporarily unavailable.'), { googleStatus: response.status });
  }
  return response.json();
}

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function required(value, max = 180) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fail(400, 'Enter a valid location.');
  return value.trim();
}
function location(p) {
  if (!Number.isFinite(p?.latitude) || !Number.isFinite(p?.longitude) ||
      Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180) throw fail(400, 'Invalid map position.');
  return { latitude: p.latitude, longitude: p.longitude };
}
async function read(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (Buffer.byteLength(data) > 8192) throw fail(413, 'Request is too large.');
  }
  try {
    const body = JSON.parse(data);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw fail(400, 'Invalid request.');
  }
}

// ---- Restaurants ----
// One field mask for every restaurant search. Rating, hours, price, phone and website are Enterprise fields;
// dine-in, takeout, delivery, reservations and "serves" flags are Enterprise + Atmosphere. A request is billed
// once at the highest tier in its mask, so these card fields cost one SKU per request, not one per field.
const restaurantFields = basic + ',photos,primaryType,primaryTypeDisplayName,types,businessStatus,rating,userRatingCount,' +
  'priceLevel,priceRange,currentOpeningHours,regularOpeningHours,utcOffsetMinutes,nationalPhoneNumber,' +
  'internationalPhoneNumber,websiteUri,dineIn,takeout,delivery,reservable,servesBreakfast,servesBrunch,' +
  'servesLunch,servesDinner,servesVegetarianFood';
// The details page adds Google reviews, the editorial summary and Google Maps links (same tier).
const restaurantDetailFields = restaurantFields + ',reviews,editorialSummary,googleMapsLinks';
/** Every kind of place that serves food or drink and is listed in Discover by default. */
const foodTypes = [
  'restaurant', 'fast_food_restaurant', 'cafe', 'coffee_shop', 'bakery', 'bar', 'pub', 'meal_takeaway',
  'fine_dining_restaurant', 'diner', 'sandwich_shop', 'pizza_restaurant', 'food_court', 'deli',
];
/** Text Search groups for the default search; each one is run over every area of the grid. */
const defaultGroups = [
  { text: 'restaurants', type: 'restaurant' },
  { text: 'fast food', type: 'fast_food_restaurant' },
  { text: 'cafes', type: 'cafe' },
  { text: 'coffee shops', type: 'coffee_shop' },
  { text: 'bakeries', type: 'bakery' },
  { text: 'bars', type: 'bar' },
  { text: 'fine dining', type: 'fine_dining_restaurant' },
  // Google has no dedicated food truck type, so this one is a plain text search.
  { text: 'food trucks' },
];
/**
 * Cuisines. `type` is the Google place type used for exact filtering; cuisines without one (Haitian) use
 * Google's text search for "<label> restaurant", so results are the places Google itself matches.
 */
const cuisines = {
  haitian: { label: 'Haitian' }, caribbean: { label: 'Caribbean', type: 'caribbean_restaurant' },
  american: { label: 'American', type: 'american_restaurant' }, italian: { label: 'Italian', type: 'italian_restaurant' },
  mexican: { label: 'Mexican', type: 'mexican_restaurant' }, chinese: { label: 'Chinese', type: 'chinese_restaurant' },
  japanese: { label: 'Japanese', type: 'japanese_restaurant' }, french: { label: 'French', type: 'french_restaurant' },
  indian: { label: 'Indian', type: 'indian_restaurant' }, thai: { label: 'Thai', type: 'thai_restaurant' },
  korean: { label: 'Korean', type: 'korean_restaurant' }, vietnamese: { label: 'Vietnamese', type: 'vietnamese_restaurant' },
  mediterranean: { label: 'Mediterranean', type: 'mediterranean_restaurant' }, greek: { label: 'Greek', type: 'greek_restaurant' },
  middle_eastern: { label: 'Middle Eastern', type: 'middle_eastern_restaurant' }, spanish: { label: 'Spanish', type: 'spanish_restaurant' },
  african: { label: 'African', type: 'african_restaurant' }, brazilian: { label: 'Brazilian', type: 'brazilian_restaurant' },
  pizza: { label: 'Pizza', type: 'pizza_restaurant' }, seafood: { label: 'Seafood', type: 'seafood_restaurant' },
  sushi: { label: 'Sushi', type: 'sushi_restaurant' }, steak: { label: 'Steakhouse', type: 'steak_house' },
  barbecue: { label: 'Barbecue', type: 'barbecue_restaurant' }, burgers: { label: 'Burgers', type: 'hamburger_restaurant' },
};
/** Diets Google lists as a place type; halal has none, so it uses text search. */
const diets = {
  vegetarian: { label: 'vegetarian', type: 'vegetarian_restaurant' },
  vegan: { label: 'vegan', type: 'vegan_restaurant' },
  halal: { label: 'halal' },
};
const radiusMiles = [1, 5, 10, 25, 50];
// Grid size per radius. Text Search returns at most 60 places per query and area, so a wider radius
// is split into more areas; areas entirely outside the circle are skipped.
const gridSize = { 1: 1, 5: 3, 10: 5, 25: 7, 50: 9 };
const MILE_KM = 1.609344;

/** Areas covering a circle, nearest to the center first. */
function grid(center, miles) {
  const n = gridSize[miles];
  const radiusKm = miles * MILE_KM;
  const tileKm = radiusKm * 2 / n;
  const half = (n - 1) / 2;
  const cells = [];
  for (let row = -half; row <= half; row++) {
    for (let col = -half; col <= half; col++) {
      // Distance from the center to the nearest point of the cell, in tiles.
      const dx = Math.max(0, Math.abs(col) - 0.5), dy = Math.max(0, Math.abs(row) - 0.5);
      if (Math.hypot(dx, dy) * tileKm > radiusKm) continue;
      cells.push({ row, col, order: row * row + col * col });
    }
  }
  cells.sort((a, b) => a.order - b.order);
  const latStep = tileKm / 111.32;
  const lngStep = tileKm / (111.32 * Math.max(0.2, Math.cos(center.latitude * Math.PI / 180)));
  return cells.map(({ row, col }) => {
    const lat = center.latitude + row * latStep, lng = center.longitude + col * lngStep;
    return {
      low: { latitude: clampLat(lat - latStep / 2), longitude: wrap(lng - lngStep / 2) },
      high: { latitude: clampLat(lat + latStep / 2), longitude: wrap(lng + lngStep / 2) },
    };
  });
}

/**
 * The full list of searches for one restaurant query. The server keeps no state: each request rebuilds this
 * list from the same input, and the cursor says which search (and which Google page of it) comes next.
 * Nearby Search (up to 20 places) gives a quick first answer; Text Search then walks every area and group,
 * up to 3 pages of 20 each, so results are not limited to the first 20 or 60.
 */
function restaurantPlan(input) {
  const center = location(input.point);
  const miles = input.radius;
  if (!radiusMiles.includes(miles)) throw fail(400, 'Choose a search radius.');
  const cuisine = input.cuisine === undefined ? undefined : cuisines[input.cuisine];
  if (input.cuisine !== undefined && (typeof input.cuisine !== 'string' || !Object.hasOwn(cuisines, input.cuisine))) throw fail(400, 'Choose a cuisine.');
  const diet = input.diet === undefined ? undefined : diets[input.diet];
  if (input.diet !== undefined && (typeof input.diet !== 'string' || !Object.hasOwn(diets, input.diet))) throw fail(400, 'Choose a diet.');
  let query;
  if (input.query !== undefined) {
    if (typeof input.query !== 'string' || input.query.length > 80) throw fail(400, 'Enter a shorter search.');
    query = input.query.trim().replace(/\s+/g, ' ') || undefined;
  }
  const radiusM = Math.min(50000, miles * MILE_KM * 1000);
  const circle = { circle: { center, radius: radiusM } };
  const nearby = [];
  let groups;
  if (!cuisine && !diet && !query) {
    nearby.push({ nearby: foodTypes, rank: 'DISTANCE' }, { nearby: foodTypes, rank: 'POPULARITY' });
    groups = defaultGroups;
  } else {
    // A single type is exact; anything combined (e.g. "halal Mexican" or a typed dish) uses Google's text matching.
    const exactType = !query && (cuisine && !diet ? cuisine.type : !cuisine && diet ? diet.type : undefined);
    const words = [diet?.label, cuisine?.label, query ?? 'restaurant'].filter(Boolean).join(' ');
    const text = query ? words : words.replace(/ restaurant$/, '') + ' restaurant';
    if (exactType) nearby.push({ nearby: [exactType], rank: 'DISTANCE' }, { nearby: [exactType], rank: 'POPULARITY' });
    groups = [exactType ? { text, type: exactType } : { text }];
  }
  const areas = grid(center, miles);
  const tasks = [...nearby];
  for (const area of areas) for (const group of groups) tasks.push({ area, group });
  return { tasks, circle };
}

function cleanRestaurant(p) {
  const money = (m) => m && Number.isFinite(Number(m.units)) ? Number(m.units) + (m.nanos ?? 0) / 1e9 : undefined;
  const start = money(p.priceRange?.startPrice), end = money(p.priceRange?.endPrice);
  const priceLevels = { PRICE_LEVEL_FREE: 0, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };
  const https = (uri) => typeof uri === 'string' && uri.startsWith('https://') ? uri : undefined;
  return {
    ...clean(p),
    // Today's hours including holiday changes, when Google has them; otherwise the regular week.
    hours: p.currentOpeningHours?.weekdayDescriptions ?? p.regularOpeningHours?.weekdayDescriptions,
    opens: p.currentOpeningHours?.nextOpenTime,
    cuisine: p.primaryTypeDisplayName?.text, primaryType: p.primaryType,
    types: Array.isArray(p.types) ? p.types.slice(0, 20) : undefined,
    price: priceLevels[p.priceLevel],
    priceRange: start !== undefined ? { currency: p.priceRange.startPrice.currencyCode, low: start, high: end } : undefined,
    phone: p.nationalPhoneNumber, intlPhone: p.internationalPhoneNumber,
    dineIn: p.dineIn, takeout: p.takeout, delivery: p.delivery, reservable: p.reservable,
    serves: {
      breakfast: p.servesBreakfast, brunch: p.servesBrunch, lunch: p.servesLunch, dinner: p.servesDinner,
      vegetarian: p.servesVegetarianFood,
    },
    summary: p.editorialSummary?.text,
    links: p.googleMapsLinks ? {
      directions: https(p.googleMapsLinks.directionsUri), reviews: https(p.googleMapsLinks.reviewsUri),
      photos: https(p.googleMapsLinks.photosUri), place: https(p.googleMapsLinks.placeUri),
    } : undefined,
    // Up to 5 reviews, as Google returns them, with the author attribution Google requires.
    // `reviews` (from clean) is the review count; the written reviews go in `reviewList`.
    reviewList: Array.isArray(p.reviews) ? p.reviews.slice(0, 5).map(r => ({
      rating: r.rating, text: r.text?.text ?? r.originalText?.text, when: r.relativePublishTimeDescription,
      published: r.publishTime, author: r.authorAttribution?.displayName, authorUri: https(r.authorAttribution?.uri),
      authorPhoto: https(r.authorAttribution?.photoUri), link: https(r.googleMapsUri),
    })).filter(r => r.author) : undefined,
  };
}

async function restaurantPage(input) {
  const { tasks, circle } = restaurantPlan(input);
  const cursor = input.cursor ?? { task: 0 };
  if (!cursor || typeof cursor !== 'object' || !Number.isInteger(cursor.task) || cursor.task < 0 || cursor.task >= tasks.length) {
    throw fail(400, 'Invalid page.');
  }
  const token = cursor.pageToken;
  if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2000)) throw fail(400, 'Invalid page.');
  const task = tasks[cursor.task];
  let result;
  if (task.nearby) {
    result = await googleRaw(':searchNearby', mask(restaurantFields), {
      includedTypes: task.nearby, maxResultCount: 20, rankPreference: task.rank, locationRestriction: circle,
    });
  } else {
    const body = {
      textQuery: task.group.text, pageSize: 20, locationRestriction: { rectangle: task.area },
      ...(task.group.type ? { includedType: task.group.type, strictTypeFiltering: true } : {}),
      ...(token ? { pageToken: token } : {}),
    };
    try {
      result = await googleRaw(':searchText', mask(restaurantFields) + ',nextPageToken', body);
    } catch (error) {
      // A type Google doesn't accept in this region: fall back to its text matching instead of failing.
      if (error.googleStatus !== 400 || !body.includedType) throw error;
      delete body.includedType; delete body.strictTypeFiltering;
      result = await googleRaw(':searchText', mask(restaurantFields) + ',nextPageToken', body);
    }
  }
  const places = (result.places ?? []).filter(p => p.location && p.businessStatus !== 'CLOSED_PERMANENTLY').map(cleanRestaurant);
  const next = result.nextPageToken ? { task: cursor.task, pageToken: result.nextPageToken } :
    cursor.task + 1 < tasks.length ? { task: cursor.task + 1 } : null;
  return { places, next, done: cursor.task + 1, total: tasks.length };
}

// ---- Travel times (Routes API, computeRouteMatrix) ----
const routesPerClient = Number(process.env.RATE_LIMIT_ROUTES_PER_CLIENT || 30);
const routesPerProcess = Number(process.env.RATE_LIMIT_ROUTES_TOTAL || 150);
const routeLimit = limiter(routesPerClient, routesPerProcess);
// Walking times are only asked for within this straight-line distance; farther places show driving only.
const WALK_LIMIT_KM = 5;
// When Google says the Routes API isn't enabled for the key, stop asking for a while.
let routesOffUntil = 0;
async function matrix(origin, points, mode) {
  const waypoint = (p) => ({ waypoint: { location: { latLng: p } } });
  const response = await fetch('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,condition' },
    body: JSON.stringify({
      origins: [waypoint(origin)], destinations: points.map(waypoint), travelMode: mode,
      ...(mode === 'DRIVE' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (response.status === 403) {
    routesOffUntil = Date.now() + 10 * 60000;
    console.warn('Routes API refused the key (enable Routes API for it to show travel times).');
    return null;
  }
  if (!response.ok) {
    console.warn('Routes response:', response.status);
    throw fail(502, 'Travel times are temporarily unavailable.');
  }
  const elements = await response.json();
  return Array.isArray(elements) ? elements : [];
}
async function travelTimes(input) {
  if (!key) throw fail(503, 'Live Places is not configured.');
  const origin = location(input.origin);
  if (!Array.isArray(input.places) || !input.places.length || input.places.length > 25) throw fail(400, 'Invalid request.');
  const places = input.places.map(p => {
    if (typeof p?.id !== 'string' || p.id.length > 250) throw fail(400, 'Invalid request.');
    return { id: p.id, point: location(p.point) };
  });
  if (Date.now() < routesOffUntil) return { available: false, times: {} };
  const walkable = places.filter(p => distanceKm(origin, p.point) <= WALK_LIMIT_KM);
  const [drive, walk] = await Promise.all([
    matrix(origin, places.map(p => p.point), 'DRIVE'),
    walkable.length ? matrix(origin, walkable.map(p => p.point), 'WALK') : [],
  ]);
  if (drive === null) return { available: false, times: {} };
  const seconds = (d) => typeof d === 'string' && /^\d+(\.\d+)?s$/.test(d) ? Math.round(parseFloat(d)) : undefined;
  const times = {};
  for (const el of drive) {
    const place = places[el.destinationIndex ?? 0];
    if (place && el.condition === 'ROUTE_EXISTS') times[place.id] = { drive: seconds(el.duration), driveMeters: el.distanceMeters };
  }
  for (const el of walk ?? []) {
    const place = walkable[el.destinationIndex ?? 0];
    if (place && el.condition === 'ROUTE_EXISTS') times[place.id] = { ...times[place.id], walk: seconds(el.duration) };
  }
  return { available: true, times };
}

const transit = createTransit({
  key, fail, location, googleRaw, distanceKm, cleanPlace: cleanRestaurant, limiter, clientAddress, searchLimit: limit,
});

const events = createEvents({ fail, location, searchLimit: limit, clientAddress });

async function handle(req) {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/health' && req.method === 'GET') return { configured: Boolean(key), events: Boolean(process.env.TICKETMASTER_KEY?.trim()) };
  if (path === '/events' && req.method === 'POST') return events(await read(req), req);
  if (path.startsWith('/transit/') || path.startsWith('/rentals')) {
    const result = await transit(path, req, read);
    if (result !== undefined) return result;
    throw fail(404, 'Unknown endpoint.');
  }
  const photo = req.method === 'GET' && photoPath.exec(path);
  if (photo) {
    if (!photoLimit(clientAddress(req))) throw fail(429, 'Too many photo requests. Try again in a minute.');
    const width = Number(new URL(req.url, 'http://localhost').searchParams.get('w')) || 800;
    return photoRedirect(photo[1], width);
  }
  if (path === '/routes' && req.method === 'POST') {
    if (!routeLimit(clientAddress(req))) throw fail(429, 'Too many travel time requests. Try again in a minute.');
    return travelTimes(await read(req));
  }
  if (!limit(clientAddress(req))) throw fail(429, 'Too many searches. Try again in a minute.');
  const restaurant = req.method === 'GET' && /^\/restaurant\/([A-Za-z0-9_-]{1,250})$/.exec(path);
  if (restaurant) {
    // `?brief=1` (saved favorites) skips reviews; the details page asks for everything.
    const brief = new URL(req.url, 'http://localhost').searchParams.get('brief') === '1';
    const result = await googleRaw('/' + restaurant[1], brief ? restaurantFields : restaurantDetailFields);
    if (!result.location) throw fail(404, 'This place is no longer available.');
    return cleanRestaurant(result);
  }
  if (req.method === 'GET' && /^\/place\/[A-Za-z0-9_-]{1,250}$/.test(path)) {
    return google('/' + path.split('/').pop(), details);
  }
  if (req.method !== 'POST') throw fail(404, 'Unknown endpoint.');
  const input = await read(req);
  if (path === '/destination' || path === '/address') {
    return google(':searchText', mask(core), {
      textQuery: required(input.query, 300), pageSize: 6,
      ...(path === '/destination' ? { includedType: 'locality' } : {}),
    });
  }
  if (path === '/explore') {
    if (!Object.hasOwn(attractionTypes, input.category)) throw fail(400, 'Choose a category.');
    const center = location(input.point);
    return google(':searchNearby', mask(details), {
      includedTypes: [attractionTypes[input.category]], maxResultCount: 14, rankPreference: 'POPULARITY',
      locationRestriction: { circle: { center, radius: 18000 } },
    });
  }
  if (path === '/explore/page') {
    if (!Object.hasOwn(attractionTypes, input.category)) throw fail(400, 'Choose a category.');
    const center = location(input.point);
    const tile = input.tile === undefined ? 0 : input.tile;
    if (!Number.isInteger(tile) || tile < 0 || tile >= tiles.length) throw fail(400, 'Invalid page.');
    const token = input.pageToken;
    if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2000)) throw fail(400, 'Invalid page.');
    const result = await googleRaw(':searchText', mask(details) + ',nextPageToken', {
      textQuery: searchWords[input.category], includedType: attractionTypes[input.category], strictTypeFiltering: true,
      pageSize: 20, locationRestriction: { rectangle: tileBox(center, tile) }, ...(token ? { pageToken: token } : {}),
    });
    const places = (result.places ?? []).filter(p => p.location).map(clean);
    const next = result.nextPageToken ? { tile, pageToken: result.nextPageToken } :
      tile + 1 < tiles.length ? { tile: tile + 1 } : null;
    return { places, next, area: tile + 1, areas: tiles.length };
  }
  if (path === '/restaurants') return restaurantPage(input);
  if (path === '/photos/match') {
    // Finds the Google place for a built-in sample destination or place, so its photos come from that place ID.
    const center = location(input.point);
    const [match] = await google(':searchText', mask('id,displayName,location,photos'), {
      textQuery: required(input.query, 300), pageSize: 1,
      locationBias: { circle: { center, radius: 3000 } },
    });
    return match && distanceKm(center, match.point) <= 5 ? { id: match.id, photos: match.photos } : { photos: [] };
  }
  if (path === '/nearby') {
    if (!Object.hasOwn(transportTypes, input.mode)) throw fail(400, 'Choose a transport type.');
    // Transit stops are listed without photos.
    return google(':searchNearby', mask(basic), {
      includedTypes: transportTypes[input.mode], maxResultCount: 20, rankPreference: 'DISTANCE',
      locationRestriction: { circle: { center: location(input.point), radius: 12000 } },
    });
  }
  throw fail(404, 'Unknown endpoint.');
}

http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = await handle(req);
    if (result?.[REDIRECT]) {
      res.statusCode = 302;
      res.setHeader('Location', result[REDIRECT]);
      res.end();
      return;
    }
    res.end(JSON.stringify(result));
  } catch (err) {
    res.statusCode = err.status ?? (err.name === 'TimeoutError' ? 504 : 500);
    res.end(JSON.stringify({ error: err.status ? err.message : 'Live search is temporarily unavailable.' }));
  }
}).listen(port, '0.0.0.0', () => console.log('Wayfarer API listening on ' + port));
