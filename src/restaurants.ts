/**
 * Restaurant discovery: types, filters, sorting and formatting. Everything shown comes from Google Places;
 * a field Google doesn't return is left out rather than guessed.
 */
import { distance, Place, Point } from './travel';

export type Review = {
  rating?: number; text?: string; when?: string; published?: string;
  author: string; authorUri?: string; authorPhoto?: string; link?: string;
};
export type Restaurant = Place & {
  cuisine?: string; primaryType?: string; types?: string[];
  /** 0 (free) to 4 ($$$$), as Google lists it. */
  price?: number; priceRange?: { currency?: string; low: number; high?: number };
  opens?: string; phone?: string; intlPhone?: string;
  dineIn?: boolean; takeout?: boolean; delivery?: boolean; reservable?: boolean;
  serves?: { breakfast?: boolean; brunch?: boolean; lunch?: boolean; dinner?: boolean; vegetarian?: boolean };
  summary?: string;
  /** Up to 5 written Google reviews (details only). `reviews` is the review count. */
  reviewList?: Review[];
  links?: { directions?: string; reviews?: string; photos?: string; place?: string };
};
export type RestaurantCursor = { task: number; pageToken?: string };
export type RestaurantPage = { places: Restaurant[]; next: RestaurantCursor | null; done: number; total: number };
export type TravelTime = { drive?: number; driveMeters?: number; walk?: number };

export const RADII = [1, 5, 10, 25, 50] as const;
export type Radius = typeof RADII[number];
export const MILE_KM = 1.609344;

/** Cuisine keys match the server's list. */
export const CUISINES: [string, string][] = [
  ['haitian', 'Haitian'], ['caribbean', 'Caribbean'], ['american', 'American'], ['italian', 'Italian'],
  ['mexican', 'Mexican'], ['chinese', 'Chinese'], ['japanese', 'Japanese'], ['french', 'French'], ['indian', 'Indian'],
  ['thai', 'Thai'], ['korean', 'Korean'], ['vietnamese', 'Vietnamese'], ['mediterranean', 'Mediterranean'],
  ['greek', 'Greek'], ['middle_eastern', 'Middle Eastern'], ['spanish', 'Spanish'], ['african', 'African'],
  ['brazilian', 'Brazilian'], ['pizza', 'Pizza'], ['seafood', 'Seafood'], ['sushi', 'Sushi'], ['steak', 'Steakhouse'],
  ['barbecue', 'Barbecue'], ['burgers', 'Burgers'],
];
export type Diet = 'vegetarian' | 'vegan' | 'halal';
export const DIETS: [Diet, string][] = [['vegetarian', 'Vegetarian'], ['vegan', 'Vegan'], ['halal', 'Halal']];
export type Meal = 'breakfast' | 'lunch' | 'dinner';
export const MEALS: [Meal, string][] = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']];
export type RestaurantSort = 'Nearest' | 'Highest rated' | 'Most reviewed';
export const RESTAURANT_SORTS: RestaurantSort[] = ['Nearest', 'Highest rated', 'Most reviewed'];

/** Filters applied on the device to everything loaded so far. Changing them never costs a search. */
export type LocalFilters = { openNow: boolean; prices: number[]; meal?: Meal };

const miles = (km: number) => km / MILE_KM;
export const distanceMiles = (from: Point, to: Point) => miles(distance(from, to));
export function formatMiles(value: number) {
  if (value < 0.1) return '< 0.1 mi';
  return (value < 10 ? value.toFixed(1) : Math.round(value).toString()) + ' mi';
}
export function formatDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return minutes + ' min';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h + ' h' + (m ? ' ' + m + ' min' : '');
}
export const priceSymbols = (level: number) => level === 0 ? 'Free' : '$'.repeat(level);
export function priceLabel(r: Restaurant) {
  if (r.priceRange) {
    const format = (n: number) => {
      try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency: r.priceRange!.currency || 'USD', maximumFractionDigits: 0 }).format(n);
      } catch { return String(Math.round(n)); }
    };
    const range = format(r.priceRange.low) + (r.priceRange.high !== undefined ? '–' + format(r.priceRange.high) : '+');
    return (r.price !== undefined ? priceSymbols(r.price) + ' · ' : '') + range + ' per person';
  }
  return r.price !== undefined ? priceSymbols(r.price) : '';
}

/** The place's local day of the week, Monday = 0, matching Google's weekday descriptions. */
function localWeekday(offset?: number) {
  const now = new Date(Date.now() + (offset ?? -new Date().getTimezoneOffset()) * 60000);
  return (now.getUTCDay() + 6) % 7;
}
/** Today's hours as Google lists them, e.g. "11:00 AM – 10:00 PM", or undefined. */
export function todayHours(r: Place) {
  const line = r.hours?.[localWeekday(r.offset)];
  if (typeof line !== 'string') return undefined;
  const index = line.indexOf(':');
  return index > 0 ? line.slice(index + 1).trim() : line;
}
export const todayIndex = (r: Place) => localWeekday(r.offset);

function localTime(iso: string, offset: number) {
  const local = new Date(Date.parse(iso) + offset * 60000);
  if (Number.isNaN(local.getTime())) return '';
  const today = new Date(Date.now() + offset * 60000);
  const time = local.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  return local.toISOString().slice(0, 10) === today.toISOString().slice(0, 10) ? time :
    local.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }) + ' ' + time;
}
/** Open status with the next closing or opening time in the restaurant's local time. */
export function openStatus(r: Restaurant): { text: string; tone: 'open' | 'closed' | 'unknown' } {
  if (r.status === 'CLOSED_PERMANENTLY') return { text: 'Permanently closed', tone: 'closed' };
  if (r.status === 'CLOSED_TEMPORARILY') return { text: 'Temporarily closed', tone: 'closed' };
  if (r.open === undefined) return { text: 'Hours unavailable', tone: 'unknown' };
  if (r.open) {
    const time = r.close && r.offset !== undefined ? localTime(r.close, r.offset) : '';
    return { text: time ? 'Open · Closes ' + time : 'Open now', tone: 'open' };
  }
  const time = r.opens && r.offset !== undefined ? localTime(r.opens, r.offset) : '';
  return { text: time ? 'Closed · Opens ' + time : 'Closed now', tone: 'closed' };
}

const has = (r: Restaurant, ...types: string[]) => types.some(t => r.primaryType === t || r.types?.includes(t));
/** True only when Google says the place serves this meal (or is a breakfast/brunch restaurant). */
export function servesMeal(r: Restaurant, meal: Meal) {
  if (meal === 'breakfast') return r.serves?.breakfast === true || r.serves?.brunch === true || has(r, 'breakfast_restaurant', 'brunch_restaurant');
  if (meal === 'lunch') return r.serves?.lunch === true || r.serves?.brunch === true;
  return r.serves?.dinner === true;
}
export const vegetarianFriendly = (r: Restaurant) => r.serves?.vegetarian === true || has(r, 'vegetarian_restaurant', 'vegan_restaurant');

/** Applies the on-device filters and removes places outside the search circle (Text Search areas are squares). */
export function filterRestaurants(list: Restaurant[], filters: LocalFilters, origin: Point, radius: Radius) {
  return list.filter(r => distanceMiles(origin, r.point) <= radius &&
    (!filters.openNow || r.open === true) &&
    (!filters.prices.length || (r.price !== undefined && filters.prices.includes(r.price))) &&
    (!filters.meal || servesMeal(r, filters.meal)));
}
export function sortRestaurants(list: Restaurant[], sort: RestaurantSort, origin: Point) {
  const copy = [...list];
  if (sort === 'Highest rated') {
    return copy.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (b.reviews ?? 0) - (a.reviews ?? 0));
  }
  if (sort === 'Most reviewed') return copy.sort((a, b) => (b.reviews ?? 0) - (a.reviews ?? 0));
  return copy.sort((a, b) => distance(origin, a.point) - distance(origin, b.point));
}
/** Puts places that have photos first, keeping the current order within each group. */
export const photosFirst = (list: Restaurant[]) =>
  [...list.filter(r => r.photos?.length), ...list.filter(r => !r.photos?.length)];
/** Adds places not already in the list, matched by Google place ID; a newer copy replaces an older one. */
export function mergeRestaurants(current: Restaurant[], added: Restaurant[]) {
  const index = new Map(current.map((r, i) => [r.id, i]));
  const list = [...current];
  for (const r of added) {
    const at = index.get(r.id);
    if (at === undefined) { index.set(r.id, list.length); list.push(r); } else list[at] = { ...list[at], ...r };
  }
  return list;
}

/** Google Maps directions to the place. Without an origin, Google Maps starts from the traveler's location. */
export function directionsUrl(r: Place, origin?: Point, mode: 'driving' | 'walking' = 'driving') {
  const params = new URLSearchParams({
    api: '1', destination: r.title + (r.address ? ', ' + r.address : ''), destination_place_id: r.id, travelmode: mode,
  });
  if (origin) params.set('origin', origin.latitude + ',' + origin.longitude);
  return 'https://www.google.com/maps/dir/?' + params.toString();
}
/** A dialable tel: link from Google's phone number, or undefined. */
export function phoneLink(r: Restaurant) {
  const number = (r.intlPhone || r.phone || '').replace(/[^\d+]/g, '');
  return number.length >= 5 ? 'tel:' + number : undefined;
}
/** The map region that shows a search circle. */
export function regionFor(point: Point, radius: Radius) {
  const latitudeDelta = (radius * MILE_KM * 2.2) / 111.32;
  return { ...point, latitudeDelta, longitudeDelta: latitudeDelta / Math.max(0.2, Math.cos(point.latitude * Math.PI / 180)) };
}
/** The smallest radius option that covers a visible map area. */
export function radiusForRegion(latitudeDelta: number): Radius {
  const needed = miles(latitudeDelta * 111.32 / 2);
  return RADII.find(r => r >= needed) ?? 50;
}
