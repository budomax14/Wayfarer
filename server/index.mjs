import http from 'node:http';

const key = process.env.GOOGLE_PLACES_KEY;
const port = Number(process.env.PORT || 8787);
const base = 'https://places.googleapis.com/v1/places';
// `photos` is in the same billing tier as the other core fields, so asking for it adds no Places cost.
// Each image is billed separately (Place Photos) and only when the app actually displays it.
const basic = 'id,displayName,formattedAddress,location,googleMapsUri';
const core = basic + ',photos';
const details = core + ',rating,userRatingCount,currentOpeningHours,regularOpeningHours,utcOffsetMinutes,websiteUri,businessStatus';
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

function clean(p) {
  return {
    id: p.id, title: p.displayName?.text || p.formattedAddress, address: p.formattedAddress,
    point: p.location, rating: p.rating, reviews: p.userRatingCount,
    open: p.currentOpeningHours?.openNow, close: p.currentOpeningHours?.nextCloseTime,
    hours: p.regularOpeningHours?.weekdayDescriptions, offset: p.utcOffsetMinutes,
    map: p.googleMapsUri, website: p.websiteUri, status: p.businessStatus, photos: photos(p.photos),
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
    throw fail(502, 'The Places service is temporarily unavailable.');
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

async function handle(req) {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/health' && req.method === 'GET') return { configured: Boolean(key) };
  const photo = req.method === 'GET' && photoPath.exec(path);
  if (photo) {
    if (!photoLimit(clientAddress(req))) throw fail(429, 'Too many photo requests. Try again in a minute.');
    const width = Number(new URL(req.url, 'http://localhost').searchParams.get('w')) || 800;
    return photoRedirect(photo[1], width);
  }
  if (!limit(clientAddress(req))) throw fail(429, 'Too many searches. Try again in a minute.');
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
