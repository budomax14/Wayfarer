/**
 * Car rental availability adapters.
 *
 * Wayfarer shows vehicles, prices and reservation options only from an authorized rental partner API. None is
 * configured by default, so the app lists agencies from Google Places and links to their own websites. It never
 * shows estimated prices as quotes and never claims a vehicle is available.
 *
 * To add a partner, push an adapter with this shape once you have contractual API access:
 *
 *   {
 *     name: 'Partner name',
 *     // Resolve to offers the partner confirmed for these dates. Throw on errors; don't invent fallbacks.
 *     async search({ point, pickup, dropoff }) {
 *       return [{
 *         id, provider: 'Partner name', vehicle: 'Toyota Corolla or similar', category: 'Compact',
 *         image: 'https://…', transmission: 'Automatic' | 'Manual', passengers: 5, bags: 2,
 *         pickup: { name, address, point }, dropoff: { name, address, point },
 *         daily: { currency: 'USD', amount: 45.5 }, total: { currency: 'USD', amount: 182 },
 *         requirements: ['Driver 25+', 'Credit card'], bookingUrl: 'https://…',  // the partner's own reservation page
 *       }];
 *     },
 *   }
 *
 * Keep partner credentials in environment variables read here, never in the app.
 */
export const rentalAdapters = [];
