/**
 * Tickets: whether a place on the trip needs one, and where to buy it.
 * Google doesn't say whether a place needs a ticket, so the app guesses from the place's type and the
 * traveler confirms or changes it. Their choice is saved on the stop (`Saved.ticket`).
 */
import type { Place, Saved, TicketStatus } from './travel';

// Place types that usually charge admission or sell tickets.
const ticketTypes = new Set([
  'museum', 'zoo', 'aquarium', 'amusement_park', 'water_park', 'theme_park', 'observation_deck', 'stadium', 'arena',
  'planetarium', 'wildlife_park', 'castle', 'botanical_garden', 'performing_arts_theater', 'concert_hall', 'opera_house',
  'movie_theater', 'casino',
]);
// Place types that are usually free to enter.
const freeTypes = new Set([
  'park', 'city_park', 'plaza', 'church', 'place_of_worship', 'mosque', 'synagogue', 'hindu_temple', 'market',
  'farmers_market', 'beach', 'hiking_area', 'garden', 'monument', 'library', 'restaurant', 'cafe', 'bar',
]);

/** The app's guess from Google's place types: 'needed', 'none', or undefined when it can't tell. */
export function guessTicket(place?: Place): 'needed' | 'none' | undefined {
  if (place?.event) return 'needed';
  const types = place?.types;
  if (!types?.length) return undefined;
  if (types.some(type => ticketTypes.has(type))) return 'needed';
  if (types.some(type => freeTypes.has(type))) return 'none';
  return undefined;
}

/** The traveler's choice, or else the guess. */
export const ticketStatus = (stop: Saved, place?: Place): TicketStatus | undefined => stop.ticket ?? guessTicket(place);

/** True when the place needs a ticket the traveler doesn't have yet. */
export const stillNeedsTicket = (stop: Saved, place?: Place) => ticketStatus(stop, place) === 'needed';

/** The place's official website, or a web search for its tickets when Google has no website. */
export function ticketUrl(place: Place) {
  if (place.event?.url && /^https:\/\//i.test(place.event.url)) return place.event.url;
  if (place.website && /^https:\/\//i.test(place.website)) return place.website;
  const city = place.address?.split(',').slice(-2, -1)[0]?.trim();
  return 'https://www.google.com/search?q=' + encodeURIComponent([place.title, city, 'tickets'].filter(Boolean).join(' '));
}

/** Sets or clears the traveler's ticket choice for a stop. */
export function setTicket<T extends { stops: Saved[] }>(trip: T, id: string, ticket: TicketStatus | undefined): T {
  return { ...trip, stops: trip.stops.map(stop => {
    if (stop.id !== id) return stop;
    const { ticket: _t, ...rest } = stop;
    return ticket ? { ...rest, ticket } : rest;
  }) };
}
