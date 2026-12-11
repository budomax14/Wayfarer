# Wayfarer

Wayfarer is an Expo and React Native travel planner for iOS and Android. Start with the included Toronto, Niagara Falls, and New York sample guides, or connect a Places backend for city search and live place details.

## Run locally

Use Node 22 or later.

```sh
npm ci
npx expo start
```

Use an Expo Go version that supports SDK 58 or create a matching development build. Scan the QR code on a phone on the same network. The sample guides, itinerary, and lodging links work without service credentials. The default iOS map in the sample guide uses Apple Maps. An Android release build needs a Maps SDK key for the embedded map.

## Connect live discovery

1. Enable **Places API (New)** and billing in a Google Cloud project. Create and restrict a server-side key to Places; set quotas and billing alerts.
2. Copy `.env.example` to `.env`. Set `GOOGLE_PLACES_KEY` on the Node host and run `npm run api`. A production host must front the API with HTTPS and restrict abuse at the gateway, using authentication or app attestation, per-client quotas, and provider budget limits. The bundled limits are per process and intended for development; adjust them with `RATE_LIMIT_PER_CLIENT` and `RATE_LIMIT_TOTAL`. Behind one proxy or load balancer, set `TRUST_PROXY=1` so each traveler is counted separately instead of all sharing the proxy's address.
3. Set `EXPO_PUBLIC_API_URL` to the server URL reachable from your phone. For development on the same Wi-Fi, use your computer's LAN IP, such as `http://192.168.1.10:8787`. Use HTTPS for production. Restart Metro after changing the app environment.
4. For maps with embedded live pins in signed builds, enable **Maps SDK for Android** and **Maps SDK for iOS**. Set `ANDROID_MAPS_KEY` and `IOS_MAPS_KEY` at build time. Restrict the Android key to the package plus the signing SHA-1 and the iOS key to the bundle identifier. Rebuild after changing keys. External Google Maps links work without native keys.

### Host the API on Render

`render.yaml` describes the server for [Render](https://render.com). In Render, choose **New → Blueprint**, connect this GitHub repository, and enter `GOOGLE_PLACES_KEY` when asked (it stays in Render, not in the repository). Render builds with `npm ci --omit=dev`, starts `node server/index.mjs`, checks `/health`, sets `TRUST_PROXY=1`, and redeploys on every push to the connected branch. The free plan sleeps after 15 idle minutes and takes about 30 seconds to wake; the Starter plan stays on. Put the service's `https://….onrender.com` address in `EXPO_PUBLIC_API_URL` under the build profiles in `eas.json`, because EAS builds don't upload the git-ignored `.env`.

The server performs live lookups for categories, place details and addresses. Closing times come from current hours when Google provides them and ratings include counts where available. Recommendations use rating, number of ratings, and current open status. Explore lists every place it finds with its rating and review count, sortable by Recommended, Highest rated, or Most reviewed. **Show more** pages through Google results across a 3 × 3 grid of 4 km squares around the destination (about 12 km across), so a busy city can return hundreds of restaurants; each tap is one Places Text Search request. The app stores itineraries on the device and saves live Google place IDs for later retrieval. The address selected in Transport stays in the current app session and goes to the configured Places backend when searched.

## Photos

With a connected Places service, places and destinations show real photos from Google Places (New), matched by Google place ID:

- **Covers.** The Explore hero, place rows, destination search results, stay search results, and saved trips show the place's first photo. Transit stops are listed without photos.
- **Gallery.** A place's details page has a swipeable gallery of up to 10 photos with a page counter. Tapping a photo opens it full screen; swipe between photos, and on iOS pinch to zoom.
- **Loading.** Covers load only when they scroll near the screen, and gallery photos one page at a time as the traveler swipes. A pulsing placeholder shows while a photo loads; a neutral tile shows when a place has no photos or a photo can't load.
- **Sample guide.** The built-in Toronto, Niagara Falls, and New York samples have no Google place ID. With a Places service connected, the server finds the matching Google place near the sample's coordinates and shows that place's photos. Without a service, samples show the neutral tile. The app contains no bundled destination photos.
- **Attribution.** Every photo is shown with its author credit ("Photo: name"), linked to the author's Google Maps profile, and screens with Places content show the Google Maps attribution.

How photos reach the app: Google's search and details responses include photo references (`photos` is in the same billing tier as the fields already requested, so it adds no search cost). The app loads an image from `GET /photo/<reference>?w=<width>` on the Wayfarer server. The server asks Google for a short-lived image URL with `skipHttpRedirect=true` and redirects the app to it. That URL doesn't contain the API key, so the key never leaves the server.

Storage: Google's terms don't allow storing Places photos or photo references beyond temporary use. Photos and references are kept in memory for the app session only (images use `expo-image` with a memory-only cache) and are never written to the device. Trips store place IDs only, which Google allows keeping. The server stores nothing.

### Google Cloud setup for photos

1. Use the same Google Cloud project and server key as live discovery. Place Photos is part of **Places API (New)**; there is no separate API to enable. If the key has API restrictions, **Places API (New)** must be allowed.
2. Check the **Place Photos** line on the [Google Maps Platform pricing page](https://developers.google.com/maps/billing-and-pricing/pricing). Each displayed image is one billed request; the app asks for widths of 320 px (rows), 1200 px (hero and gallery), and 1600 px (full screen). Set a quota for Place Photos in Google Cloud Console under **APIs & Services → Places API (New) → Quotas** and keep a budget alert on the billing account.
3. The server limits photo requests separately from searches: `RATE_LIMIT_PHOTOS_PER_CLIENT` (default 120 per minute) and `RATE_LIMIT_PHOTOS_TOTAL` (default 600 per minute per process).
4. Restart `npm run api` after changing the server. No app rebuild is needed for photos beyond the usual `EXPO_PUBLIC_API_URL`.

## Restaurants (Dining tab)

**Dining** finds restaurants, fast-food chains, cafés, coffee shops, bakeries, bars, pubs, food trucks and fine dining with live Google Places (New) data. It needs the connected Places service; without one it shows the sample guide's food places, labeled as samples.

- **Where to search.** On first open, Wayfarer asks for location permission ("while using the app" only) and searches near the traveler. Without permission it searches the destination and offers **Use my location** (or opens Settings if the traveler declined earlier). **Hotel or Airbnb** searches around a stay chosen by name or address, the destination chip searches the city center, and in Map view **Search this area** searches the visible map. The radius is 1, 5, 10, 25 or 50 miles.
- **Cards.** Each card shows what Google returns: photo with author credit, star rating, review count, cuisine (Google's primary type), price level and price range, open or closed with the next closing or opening time, today's hours, address, phone, website, dine-in, takeout and delivery, plus straight-line distance and driving and walking time. Fields Google doesn't have are left out; nothing is estimated or invented.
- **Sort and filter.** Sort by nearest, highest rated or most reviewed. **Open now**, price ($–$$$$) and **Breakfast / Lunch / Dinner** filter the loaded results on the device and include only places where Google lists that information. Cuisine (Haitian, Caribbean, American, Italian, Mexican, Chinese, Japanese, French, Indian and 15 more), **Vegetarian / Vegan / Halal** and the free-text search start a new Google search. Cuisines and diets with a Google place type use exact type filtering. Haitian, halal and combined searches such as "halal Mexican" have no Google type, so they use Google's text matching, and the results are the places Google matches.
- **Map view.** Markers for the matches (nearest 300 when there are more), a preview card when a marker is tapped, and **Search this area** after the map is moved or zoomed. Google's terms allow Places content only on a Google map, so on iOS the embedded map needs `IOS_MAPS_KEY` in the build (not Expo Go); otherwise Map view offers the results in Google Maps.
- **Details page.** Swipeable photo gallery and full-screen viewer, rating, up to 5 Google reviews with author attribution (the API returns at most 5) and a link to all reviews on Google Maps, hours for the week with today highlighted, service options, Google's editorial summary, a map, and buttons for directions, calling, the website, favorites and **Add to day N** of the current trip. **Reserve a table** appears only when Google reports the place as `reservable`. The Places API doesn't provide booking links, so the button offers to call the restaurant (or open its website) or open Google Maps, where any booking partner is listed. It doesn't book in the app.
- **Favorites.** Hearts save Google place IDs on the device (`wayfarer-favorite-restaurants-v1`), and **Saved** reloads their details from Google.

**How the app finds more than 20 restaurants.** Nearby Search returns at most 20 places, and Text Search at most 60 per query (3 pages of 20). The server builds a fixed plan for each search: two Nearby Searches (nearest and most popular), then Text Search for each group (restaurants, fast food, cafés, coffee shops, bakeries, bars, fine dining, food trucks) over a grid of areas covering the radius, nearest areas first (1 area at 1 mi up to about 77 at 50 mi). The app walks this plan as the traveler scrolls or taps **Load more**, removes duplicates by place ID, and drops results outside the circle. Each automatic load stops once a screenful of matches is showing, so a search doesn't use up quota in the background. The server keeps no state: the cursor names the next step of the plan.

**Costs.** A restaurant search uses one field mask (`restaurantFields` in `server/index.mjs`). The fields for rating, hours, price, phone and website are in the Enterprise tier, and dine-in, takeout, delivery, reservable and meal fields are in Enterprise + Atmosphere. Each request is billed once at the highest tier in its mask. The details page adds reviews, editorial summary and Google Maps links to the same tier. Filters such as open now, price and meal run on the device and cost nothing. Travel times use the **Routes API** (`computeRouteMatrix`, traffic-unaware). They're requested only for cards that scroll into view, in batches of up to 25, and walking times only for places within 5 km (about 3 mi). Each card is up to two billed elements.

**Setup.**
1. In the same Google Cloud project, enable **Routes API** in addition to **Places API (New)**, and allow both in the server key's API restrictions. Without Routes API, cards show distance only; the server notices the refusal and stops asking for 10 minutes.
2. Set quotas and budget alerts for Nearby Search, Text Search, Place Details, Place Photos and Compute Route Matrix. The server's own per-minute limits are `RATE_LIMIT_PER_CLIENT` / `RATE_LIMIT_TOTAL` for searches and details, and `RATE_LIMIT_ROUTES_PER_CLIENT` / `RATE_LIMIT_ROUTES_TOTAL` for travel times.
3. `expo-location` is a native module. Rebuild the development or EAS build after pulling this change. Expo Go already includes it. The iOS permission text is in `app.config.js`.

**Storage and Google's policies.** Restaurant data, photos, reviews and travel times are kept in memory for the app session only. The device stores favorites and trip stops as place IDs, which Google allows keeping indefinitely. Screens with Places content show the Google Maps attribution, photos show their authors, and reviews show the reviewer's name and photo linked to their Google Maps profile.

## Events (Events tab)

The Events tab lists concerts, comedy, theater and musicals, arts, sports and family shows near the traveler's stay (or the city center), filtered by kind, distance (3 to 30 mi) and dates: the current trip's dates, the next 7 or 30 days, or any time. Each event shows its date and local start time, venue, distance, price range when the provider gives one, and a Cancelled or Postponed badge when it applies. **Get tickets** opens the event's ticket page; **Add to trip** saves it on the day it happens when the trip has dates, otherwise on the selected day. Saved events are stored whole on the trip and count as needing a ticket.

Listings come from the Ticketmaster Discovery API through `server/events.mjs` (`POST /events`). Get a free key at developer.ticketmaster.com (default quota 5,000 calls a day, 5 per second) and set `TICKETMASTER_KEY` on the server: in `.env` for local development, and in the Render dashboard for the hosted API. Without it the tab says events aren't connected. Each search or **Show more events** tap is one call and counts toward the general search rate limit. Small local events that aren't sold through Ticketmaster's platforms won't appear.

## Getting around (Transport tab)

The Transport tab has four sections. Each one can search near the traveler (location permission is requested "while using the app"), a hotel, Airbnb, airport or any address chosen through the place picker, or the destination.

- **Nearby.** Bus stops, subway, train and tram stations and ferry terminals on a list or map, with radius 0.25–5 mi and a mode filter. Stops from a connected agency come first and are tagged **Live** (realtime feed) or **Timetable** (static GTFS). Stops that only Google Maps knows are listed too, without times. Walking times for the nearest 25 stops come from the Routes API.
- **Stop page.** Line badges in agency colors, wheelchair information as the agency or Google reports it, walking directions, service alerts, and a departure board refreshed every 30 seconds while it's open, with the last-updated time. Each departure is labeled **Live** or **Scheduled** and shows its countdown, delay, cancellation and platform when the agency provides them. Timetable networks also show today's first and last departure per line. Tapping a live departure shows the trip's upcoming stops with predicted times, and the vehicle on the map when the agency publishes positions.
- **Plan.** Enter any destination to compare walking, cycling, driving, rental car and public transit. Transit includes Google's alternatives plus bus-only, subway-only and rail-only searches, which find ferry, tram and mixed routes when Google offers them. Each option shows duration, distance, departure and arrival times, transfers, walking, and the fare when Google has the agency's published fare. Sort by fastest, cheapest, fewest transfers or least walking. Transit times in the planner are Google's schedule data and are labeled as scheduled. Uber and Lyft appear as placeholders for a future integration.
- **Rentals.** Car rental agencies from Google Places (all brands and independents) with photos, ratings, hours, distance, address, phone, and links to the agency's website for booking. Google doesn't provide brand logos, so agencies are shown with their Google photos. **Check available vehicles** asks the authorized rental partners in `server/rentals.mjs`. None is configured, so the app explains that vehicles and prices come from the agency's site. It never shows estimated prices or claims availability.
- **Alerts.** Save a planned route to have its fastest transit option checked when the app opens and every 5 minutes while it's open, against the connected agencies' alerts. Affected routes show the alerts and alternatives that avoid the affected lines. With disruption notifications turned on, new alerts trigger a local notification. Departure reminders schedule a local notification 5, 10 or 15 minutes before a transit route's departure. There is no background checking or push service.

### Live transit providers

The server picks providers by location (`server/transit.mjs`):

| Network | How | Status |
| --- | --- | --- |
| Transport for London (tube, bus, DLR, Overground, Elizabeth line, tram, river) | TfL Unified API: stops, live arrivals, vehicle's next stops, line status | Built in. Works without a key; set `TFL_APP_KEY` for production limits. TfL doesn't publish vehicle coordinates. |
| Any GTFS + GTFS Realtime network | `server/gtfs.mjs`: static timetable (stops, routes, trips, calendars, stop times) plus TripUpdates, VehiclePositions and Alerts | Configure in `server/transit-networks.json` |
| Everywhere else | Google Places stops without times, plus the Google Routes planner | Built in |

To add a network, copy `server/transit-networks.example.json` to `server/transit-networks.json`, fill in the agency's static GTFS zip and realtime URLs, set `"enabled": true` and restart the server. Write keys as `$ENV_NAME` and set them in the server environment. The example lists MTA Subway and TTC buses and streetcars with realtime URLs from community and Mobility Database sources. Both need the static GTFS URL and a check against the agency's developer page first. NJ Transit, GO Transit, Miami-Dade Transit and Tri-Rail are listed as placeholders: register with each agency for access and fill in the URLs it gives you. Check each agency's data licence for attribution terms.

Each server process downloads a network's static GTFS on startup and once a day, and keeps it in memory. Large networks with `stop_times.txt` can use several hundred MB; set `"schedule": false` to skip timetables and show live departures only. Realtime feeds are cached for 20 seconds and shared by all clients.

### Setup

1. Enable **Routes API** for the server key. It's needed for the planner and walking times.
2. Rebuild the app: `expo-notifications` and `expo-location` are native modules.
3. Optional: set `TFL_APP_KEY` and configure GTFS networks as above.
4. Rate limits: `RATE_LIMIT_PLANS_*` for the planner (each plan is up to 7 Routes requests) and `RATE_LIMIT_LIVE_*` for departure, trip, vehicle and alert refreshes.

## Trips

Travelers can keep several trips, including more than one to the same city. A trip can have dates; its days then follow the dates and show them, such as "Day 2 · Tue, Dec 15". Without dates, travelers add and remove days themselves. Stops can be reordered within a day and moved to the day before or after. Shortening a trip's dates moves stops from removed days to the last day instead of deleting them. **Suggest a plan** fills a trip's open spots. The traveler picks interests and stops per day, reviews the suggestions by day, and confirms before anything is added. Existing stops are never moved or removed. Suggestions favor well-rated places with many reviews and group nearby places on the same day. On dated trips with live hours, a place regularly closed on a day is scheduled on another day. Without a connected service, suggestions come from the sample guide.

**Open now** in Explore and Map shows only places Google reports as open at the moment. Sample places have no hours, so the filter turns on with live search.

When creating or editing a trip, travelers can add the places they want to visit, put each on a day, and set the best time to head out to it and the time to leave for the next destination. On a dated trip, each time gets a local notification at that moment ("Time to head out to …", "Time to leave for …"). Times are read in the destination's time zone when Google provides its UTC offset (live places), otherwise in the phone's time zone. Reminders are rescheduled whenever a trip changes and removed when it is deleted. Up to 50 are scheduled at once, soonest first, because iOS limits pending notifications; later ones are added as the app is reopened. Undated trips keep the times but have no reminders until dates are set. In the Itinerary, **All places** lists the trip's places with photos; tapping a place shows its photos, address, hours, the day and times planned for it, and route options (walking, transit, driving, cycling) to the next place that day, with one suggested. On the day of the visit, **Leave early** drops that place's leave reminder and the next place's head-out reminder. Places can be moved to any day or removed from the list there. The trip form also offers a **leave home** reminder: the traveler sets their home address, where the trip starts (an airport, station or first place), when they need to be there, how they're travelling (driving, transit or walking) and how early to arrive. Google's travel time for that mode (one route lookup, adjustable in 5-minute steps, or entered by hand without the Places service) sets the reminder: arrival time minus travel time minus the time to spare, in the phone's time zone. The home address is saved on the device as a Google place ID. With **Where you're staying** and a **Time to spend** for each place, the app works out each day's arrive and leave times from the first head-out time, using an estimated travel time between places (walking pace for short hops, otherwise an average city pace plus 10 minutes; not a Google route lookup, so it costs nothing). It checks each visit against Google's regular opening hours (the server passes Google's structured `periods` along with the display text): a place closed that weekday, closed by the time the traveler would arrive, or closing before the time they wanted there gets a warning and a **Move to day N** button for the first day where it fits. **Order by route from my stay** orders a day nearest-first from the stay. On dated trips, a **Running behind?** notification fires 10 minutes before the latest time to leave a place and still reach the next one with the time wanted there before it closes. Holiday hours aren't considered.

Trips are stored on the device under `wayfarer-trips-v2`. Itineraries saved by version 1 are converted on first launch, and the version 1 data stays in place as a backup.

## Lodging and rides

Hotels open Booking.com with destination, dates, and adult count. Dates are chosen from a calendar and default to the current trip's dates. To earn commission on hotel bookings, join the Booking.com affiliate program and set `EXPO_PUBLIC_BOOKING_AID` to your affiliate ID; links then include it as `aid`. Airbnb opens the corresponding search. Availability and prices are shown by the provider. Stays currently use outbound searches; adding in-app inventory requires approved access to a suitable provider. Uber and Lyft are placeholders in the route planner, ready for a future integration.

## Builds and release

The app uses provisional identifiers in `app.config.js`. Choose identifiers under your organization before making any store record. Configure your EAS project and credential accounts, then build:

```sh
npx eas-cli@latest build:configure
npx eas-cli@latest build --platform all --profile production
```

Use the iOS build for TestFlight and the Android build for Play Console internal testing. The Android preview profile generates an installable APK. Set the same app environment for EAS builds. Prepare your app listing, privacy policy and terms with the appropriate Google Maps references, and store privacy disclosures before a public submission. Test live services and map rendering on both platforms using the actual release credentials.

## Checks

```sh
npm run check
npx expo install --check
npx expo export --platform all
```

See `CLAUDE-PROMPT.md` to continue the project with Claude.
