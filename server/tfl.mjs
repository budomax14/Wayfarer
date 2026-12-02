/**
 * Transport for London Unified API: stops, live arrivals for every mode, and line status.
 * Works without a key at a lower rate limit; set TFL_APP_KEY (free at api-portal.tfl.gov.uk) for production.
 * TfL does not publish vehicle coordinates, so live positions aren't shown for London.
 */
const BASE = 'https://api.tfl.gov.uk';
const appKey = process.env.TFL_APP_KEY;
const cache = new Map();
// TfL's published line colours, used for line badges.
const colors = {
  bakerloo: '#B36305', central: '#E32017', circle: '#FFD300', district: '#00782A', 'hammersmith-city': '#F3A9BB',
  jubilee: '#A0A5A9', metropolitan: '#9B0056', northern: '#000000', piccadilly: '#003688', victoria: '#0098D4',
  'waterloo-city': '#95CDBA', elizabeth: '#6950A1', dlr: '#00A4A7', tram: '#84B817',
};
const modeNames = {
  tube: 'Subway', bus: 'Bus', dlr: 'Train', overground: 'Train', 'elizabeth-line': 'Train', 'national-rail': 'Train',
  tram: 'Tram', 'river-bus': 'Ferry', 'river-tour': 'Ferry', 'cable-car': 'Cable car', coach: 'Bus',
};
const stopTypes = ['NaptanMetroStation', 'NaptanRailStation', 'NaptanPublicBusCoachTram', 'NaptanFerryPort'];

async function get(path, ttl) {
  const url = BASE + path + (appKey ? (path.includes('?') ? '&' : '?') + 'app_key=' + encodeURIComponent(appKey) : '');
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (response.status === 404) return null;
  if (!response.ok) {
    console.warn('TfL response:', response.status);
    throw Object.assign(new Error('Live London data is temporarily unavailable.'), { status: 502 });
  }
  const value = await response.json();
  cache.set(path, { at: Date.now(), value });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return value;
}
const line = (l, mode) => ({ id: l.id, name: l.name, mode: modeNames[mode] ?? 'Transit', color: colors[l.id], textColor: colors[l.id] ? (l.id === 'circle' || l.id === 'hammersmith-city' || l.id === 'waterloo-city' ? '#000000' : '#FFFFFF') : undefined });

export const tfl = {
  id: 'tfl', name: 'Transport for London',
  capabilities: { live: true, vehicles: false, alerts: true, schedule: false },
  covers: (p) => p.latitude >= 51.28 && p.latitude <= 51.70 && p.longitude >= -0.52 && p.longitude <= 0.34,

  async nearby(origin, radiusKm, distanceKm) {
    const radius = Math.round(Math.min(2000, radiusKm * 1000));
    const result = await get('/StopPoint?lat=' + origin.latitude + '&lon=' + origin.longitude + '&stopTypes=' + stopTypes.join(',') +
      '&radius=' + radius + '&returnLines=true', 5 * 60000);
    return (result?.stopPoints ?? []).slice(0, 60).map(s => {
      const mode = s.modes?.[0];
      const lines = (s.lineModeGroups ?? []).flatMap(g => (g.lineIdentifier ?? []).map(id => ({ id, name: (s.lines ?? []).find(l => l.id === id)?.name ?? id, mode: g.modeName })))
        .map(l => line(l, l.mode));
      const access = (s.additionalProperties ?? []).filter(p => p.category === 'Accessibility').map(p => p.key + ': ' + p.value);
      return {
        id: 'tfl:' + s.naptanId, provider: 'tfl', providerName: 'Transport for London',
        title: s.commonName + (s.stopLetter && s.stopLetter.length <= 3 ? ' (Stop ' + s.stopLetter + ')' : ''),
        subtitle: s.indicator && !/^stop/i.test(s.indicator) ? s.indicator : undefined,
        point: { latitude: s.lat, longitude: s.lon }, modes: [...new Set((s.modes ?? []).map(m => modeNames[m] ?? 'Transit'))],
        lines: lines.length ? lines : (s.lines ?? []).map(l => line(l, mode)),
        accessibility: access.length ? access : undefined,
        distanceKm: distanceKm(origin, { latitude: s.lat, longitude: s.lon }), capabilities: this.capabilities,
      };
    });
  },

  async departures(naptanId) {
    const [arrivals, stop] = await Promise.all([
      get('/StopPoint/' + encodeURIComponent(naptanId) + '/Arrivals', 20000),
      get('/StopPoint/' + encodeURIComponent(naptanId), 3600000),
    ]);
    if (!arrivals || !stop) return null;
    const list = arrivals.map(a => ({
      time: Date.parse(a.expectedArrival), live: true, tripId: a.vehicleId, line: line({ id: a.lineId, name: a.lineName }, a.modeName),
      headsign: a.destinationName || a.towards, platform: a.platformName && a.platformName !== 'null' ? a.platformName : undefined,
      location: a.currentLocation || undefined,
    })).filter(d => Number.isFinite(d.time)).sort((a, b) => a.time - b.time).slice(0, 40);
    const lineIds = [...new Set((stop.lines ?? []).map(l => l.id))];
    const access = (stop.additionalProperties ?? []).filter(p => p.category === 'Accessibility').map(p => p.key + ': ' + p.value);
    return {
      stop: {
        id: 'tfl:' + naptanId, provider: 'tfl', providerName: 'Transport for London', title: stop.commonName,
        point: { latitude: stop.lat, longitude: stop.lon }, modes: [...new Set((stop.modes ?? []).map(m => modeNames[m] ?? 'Transit'))],
        lines: (stop.lineModeGroups ?? []).flatMap(g => (g.lineIdentifier ?? []).map(id => line({ id, name: (stop.lines ?? []).find(l => l.id === id)?.name ?? id }, g.modeName))),
        accessibility: access.length ? access : undefined, capabilities: this.capabilities,
      },
      departures: list, firstLast: [], updated: Date.now(),
      alerts: lineIds.length ? await this.alerts({ lineIds }) : [],
    };
  },

  /** The stops ahead of one vehicle, with TfL's predictions. */
  async trip(vehicleId) {
    const arrivals = await get('/Vehicle/' + encodeURIComponent(vehicleId) + '/Arrivals', 20000);
    if (!arrivals?.length) return null;
    const sorted = [...arrivals].sort((a, b) => Date.parse(a.expectedArrival) - Date.parse(b.expectedArrival));
    return {
      line: line({ id: sorted[0].lineId, name: sorted[0].lineName }, sorted[0].modeName), headsign: sorted[0].destinationName,
      stops: sorted.map(a => ({ id: a.naptanId, title: a.stationName, time: Date.parse(a.expectedArrival) })), live: true, updated: Date.now(),
    };
  },

  async vehicles() { return []; },

  /** Lines that are not running a good service. `lines` are names (e.g. "Victoria") or TfL line IDs. */
  async alerts({ lines = [], lineIds = [] } = {}) {
    const ids = [...new Set([...lineIds, ...lines.map(n => String(n).toLowerCase().replace(/ line$/, '').replace(/&/g, '').replace(/\s+/g, '-').replace(/-+/g, '-'))])]
      .filter(id => /^[a-z0-9-]{1,40}$/.test(id)).slice(0, 20);
    const path = ids.length ? '/Line/' + ids.join(',') + '/Status' : '/Line/Mode/tube,dlr,overground,elizabeth-line,tram/Status';
    let statuses;
    try { statuses = await get(path, 60000); } catch { return []; }
    return (statuses ?? []).flatMap(l => (l.lineStatuses ?? []).filter(s => s.statusSeverity !== 10).map(s => ({
      id: 'tfl:' + l.id + ':' + s.statusSeverity, provider: 'Transport for London', title: l.name + ': ' + s.statusSeverityDescription,
      detail: s.reason || undefined, lines: [line(l, l.modeName)], effect: s.statusSeverityDescription,
    })));
  },
};
