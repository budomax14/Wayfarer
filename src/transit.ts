/** Transportation types and formatting. Data comes from official agency feeds, Google Places and Google Routes. */
import { Ionicons } from '@expo/vector-icons';
import { MILE_KM } from './restaurants';
import { Point } from './travel';

export type Line = {
  id?: string; name: string; long?: string; color?: string; textColor?: string; mode?: string;
  vehicle?: string; agency?: string; agencyUrl?: string;
};
export type Capabilities = { live: boolean; vehicles: boolean; alerts: boolean; schedule: boolean };
export type ProviderInfo = Capabilities & { id: string; name: string; region?: string };
export type Stop = {
  id: string; provider: string; providerName: string; title: string; subtitle?: string; address?: string; point: Point;
  modes: string[]; lines?: Line[]; wheelchair?: 'yes' | 'no'; accessibility?: string[]; distanceKm?: number;
  capabilities: Capabilities; map?: string;
};
export type Departure = {
  time: number; live: boolean; tripId?: string; line?: Line; headsign?: string; delay?: number; canceled?: boolean;
  platform?: string; location?: string; wheelchair?: 'yes' | 'no';
};
export type ServiceAlert = { id: string; provider: string; title: string; detail?: string; lines: Line[]; effect?: string; url?: string };
export type Departures = {
  stop: Stop; departures: Departure[]; firstLast: { line?: Line; first: number; last: number }[];
  updated?: number; liveError?: boolean; alerts: ServiceAlert[]; provider: ProviderInfo; now: number; timezone?: string;
};
export type Vehicle = { id?: string; label?: string; tripId?: string; line?: Line; point: Point; bearing?: number; updated?: number };
export type TripStop = { id: string; title: string; point?: Point; time?: number; delay?: number; skipped?: boolean };
export type Trip = { line?: Line; headsign?: string; stops: TripStop[]; vehicle?: Vehicle; live: boolean; updated?: number; now: number };
export type RouteStep = {
  mode: string; seconds: number; meters: number; instruction?: string; line?: Line; from?: string; to?: string;
  departure?: string; arrival?: string; headsign?: string; stops?: number;
};
export type Money = { currency: string; amount: number };
export type RouteOption = {
  mode: string; modes: string[]; seconds: number; meters: number; transfers: number; walkSeconds: number; walkMeters: number;
  fare?: Money; leave?: number; arrive?: number; polyline?: string; steps: RouteStep[]; source: string;
};
export type RouteSort = 'Fastest' | 'Cheapest' | 'Fewest transfers' | 'Least walking';
export const ROUTE_SORTS: RouteSort[] = ['Fastest', 'Cheapest', 'Fewest transfers', 'Least walking'];
export const STOP_MODES = ['All', 'Bus', 'Subway', 'Train', 'Tram', 'Ferry'] as const;
export type StopMode = typeof STOP_MODES[number];
export const STOP_RADII = [0.25, 0.5, 1, 2, 5] as const;
export const RENTAL_RADII = [1, 5, 10, 25] as const;
/** How often live information is refreshed while it's on screen. Agencies update every 15–30 seconds. */
export const LIVE_REFRESH_MS = 30000;

type Icon = keyof typeof Ionicons.glyphMap;
const icons: Record<string, Icon> = {
  Bus: 'bus-outline', Subway: 'subway-outline', Train: 'train-outline', Tram: 'train-outline', Ferry: 'boat-outline',
  Walk: 'walk-outline', Cycle: 'bicycle-outline', Drive: 'car-outline', 'Car rental': 'key-outline', 'Cable car': 'git-commit-outline',
  Transit: 'git-network-outline', Uber: 'car-sport-outline', Lyft: 'car-sport-outline',
};
export const modeIcon = (mode?: string): Icon => icons[mode ?? ''] ?? 'git-network-outline';

export function formatMeters(meters: number) {
  const miles = meters / 1000 / MILE_KM;
  if (miles < 0.1) return Math.round(meters * 3.28084 / 10) * 10 + ' ft';
  return (miles < 10 ? miles.toFixed(1) : Math.round(miles).toString()) + ' mi';
}
export function formatSeconds(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return minutes + ' min';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h + ' h' + (m ? ' ' + m + ' min' : '');
}
/** Clock time, in the network's time zone when known (the traveler is usually there). */
export function clock(time: number, timeZone?: string) {
  try {
    return new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  } catch {
    return new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
}
/** "Due", "4 min" or a clock time for departures more than an hour away. */
export function countdown(time: number, now: number, timeZone?: string) {
  const minutes = Math.floor((time - now) / 60000);
  if (minutes <= 0) return 'Due';
  if (minutes < 60) return minutes + ' min';
  return clock(time, timeZone);
}
export function delayText(delay?: number) {
  if (delay === undefined || Math.abs(delay) < 60) return delay === undefined ? '' : 'On time';
  const minutes = Math.round(Math.abs(delay) / 60);
  return delay > 0 ? minutes + ' min late' : minutes + ' min early';
}
export function money({ currency, amount }: Money) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount); } catch { return amount.toFixed(2) + ' ' + currency; }
}
export const updatedText = (time?: number) => time ? 'Updated ' + new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';

/** Sorts route options. Options without a known fare go last when sorting by cost. */
export function sortRoutes(list: RouteOption[], sort: RouteSort) {
  const copy = [...list];
  if (sort === 'Cheapest') {
    // Walking and cycling cost nothing; driving and transit without a published fare have no known price.
    const cost = (o: RouteOption) => o.mode === 'Walk' || o.mode === 'Cycle' ? 0 : o.fare ? o.fare.amount : Infinity;
    return copy.sort((a, b) => cost(a) - cost(b) || a.seconds - b.seconds);
  }
  if (sort === 'Fewest transfers') return copy.sort((a, b) => a.transfers - b.transfers || a.seconds - b.seconds);
  if (sort === 'Least walking') return copy.sort((a, b) => a.walkMeters - b.walkMeters || a.seconds - b.seconds);
  return copy.sort((a, b) => a.seconds - b.seconds);
}
/** Google's encoded polyline format. */
export function decodePolyline(encoded: string): Point[] {
  const points: Point[] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const axis of [0, 1]) {
      let result = 0, shift = 0, byte: number;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta; else lng += delta;
    }
    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}
/** Google Maps directions; `mode` is walking, bicycling, transit or driving. Without an origin, Google uses the device location. */
export function directionsTo(point: Point, mode: 'walking' | 'bicycling' | 'transit' | 'driving', origin?: Point, placeId?: string) {
  const params = new URLSearchParams({ api: '1', destination: point.latitude + ',' + point.longitude, travelmode: mode });
  if (placeId) params.set('destination_place_id', placeId);
  if (origin) params.set('origin', origin.latitude + ',' + origin.longitude);
  return 'https://www.google.com/maps/dir/?' + params.toString();
}
const travelModes: Record<string, 'walking' | 'bicycling' | 'transit' | 'driving'> = { Walk: 'walking', Cycle: 'bicycling', Drive: 'driving', 'Car rental': 'driving' };
export const googleTravelMode = (mode: string) => travelModes[mode] ?? 'transit';
