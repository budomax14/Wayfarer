import http from 'node:http';

const key = process.env.GOOGLE_PLACES_KEY;
const port = Number(process.env.PORT || 8787);
const base = 'https://places.googleapis.com/v1/places';
const core = 'id,displayName,formattedAddress,location,googleMapsUri';
const details = core + ',rating,userRatingCount,currentOpeningHours,regularOpeningHours,utcOffsetMinutes,websiteUri,businessStatus';
const mask = (fields) => fields.split(',').map(field => 'places.' + field).join(',');
const attractionTypes = {
  Attractions: 'tourist_attraction', Museums: 'museum', Food: 'restaurant', Outdoors: 'park',
};
const transportTypes = {
  Bus: ['bus_stop', 'bus_station'], Train: ['train_station', 'subway_station', 'light_rail_station'],
  'Car rental': ['car_rental'],
};
// Rate limits are per process and reset every minute. For production, also limit at your gateway.
const perClient = Number(process.env.RATE_LIMIT_PER_CLIENT || 40);
const perProcess = Number(process.env.RATE_LIMIT_TOTAL || 180);
// Set TRUST_PROXY=1 only when the server sits behind exactly one proxy or load balancer that sets X-Forwarded-For.
const trustProxy = process.env.TRUST_PROXY === '1';
const queries = new Map();
let windowStart = Date.now();
let total = 0;

function limit(ip) {
  const now = Date.now();
  if (now - windowStart >= 60000) {
    queries.clear();
    windowStart = now;
    total = 0;
  }
  const count = queries.get(ip) ?? 0;
  if (count >= perClient || total >= perProcess) return false;
  queries.set(ip, count + 1);
  total++;
  return true;
}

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

function clean(p) {
  return {
    id: p.id, title: p.displayName?.text || p.formattedAddress, address: p.formattedAddress,
    point: p.location, rating: p.rating, reviews: p.userRatingCount,
    open: p.currentOpeningHours?.openNow, close: p.currentOpeningHours?.nextCloseTime,
    hours: p.regularOpeningHours?.weekdayDescriptions, offset: p.utcOffsetMinutes,
    map: p.googleMapsUri, website: p.websiteUri, status: p.businessStatus,
  };
}

async function google(path, fields, body) {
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
  const result = await response.json();
  if (body) return (result.places ?? []).filter(p => p.location).map(clean);
  if (!result.location) throw fail(404, 'This place is no longer available.');
  return clean(result);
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
  if (path === '/nearby') {
    if (!Object.hasOwn(transportTypes, input.mode)) throw fail(400, 'Choose a transport type.');
    return google(':searchNearby', mask(core), {
      includedTypes: transportTypes[input.mode], maxResultCount: 10, rankPreference: 'DISTANCE',
      locationRestriction: { circle: { center: location(input.point), radius: 12000 } },
    });
  }
  throw fail(404, 'Unknown endpoint.');
}

http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.end(JSON.stringify(await handle(req)));
  } catch (err) {
    res.statusCode = err.status ?? (err.name === 'TimeoutError' ? 504 : 500);
    res.end(JSON.stringify({ error: err.status ? err.message : 'Live search is temporarily unavailable.' }));
  }
}).listen(port, '0.0.0.0', () => console.log('Wayfarer API listening on ' + port));
