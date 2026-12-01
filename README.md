# Wayfarer

Wayfarer is an Expo and React Native travel planner for iOS and Android. Start with the included Toronto, Niagara Falls, and New York sample guides, or connect a Places backend for city search and live place details.

## Run locally

Use Node 22 or later.

```sh
npm ci
npx expo start
```

Use an Expo Go version that supports SDK 55 or create a matching development build. Scan the QR code on a phone on the same network. The sample guides, itinerary, and lodging links work without service credentials. The default iOS map in the sample guide uses Apple Maps. An Android release build needs a Maps SDK key for the embedded map.

## Connect live discovery

1. Enable **Places API (New)** and billing in a Google Cloud project. Create and restrict a server-side key to Places; set quotas and billing alerts.
2. Copy `.env.example` to `.env`. Set `GOOGLE_PLACES_KEY` on the Node host and run `npm run api`. A production host must front the API with HTTPS and restrict abuse at the gateway, using authentication or app attestation, per-client quotas, and provider budget limits. The bundled limits are per process and intended for development; adjust them with `RATE_LIMIT_PER_CLIENT` and `RATE_LIMIT_TOTAL`. Behind one proxy or load balancer, set `TRUST_PROXY=1` so each traveler is counted separately instead of all sharing the proxy's address.
3. Set `EXPO_PUBLIC_API_URL` to the server URL reachable from your phone. For development on the same Wi-Fi, use your computer's LAN IP, such as `http://192.168.1.10:8787`. Use HTTPS for production. Restart Metro after changing the app environment.
4. For maps with embedded live pins in signed builds, enable **Maps SDK for Android** and **Maps SDK for iOS**. Set `ANDROID_MAPS_KEY` and `IOS_MAPS_KEY` at build time. Restrict the Android key to the package plus the signing SHA-1 and the iOS key to the bundle identifier. Rebuild after changing keys. External Google Maps links work without native keys.

The server performs live lookups for categories, place details, addresses, and nearby transport. Closing times come from current hours when Google provides them and ratings include counts where available. Recommendations use rating, number of ratings, and current open status. Transport distance is straight-line distance. The app stores itineraries on the device and saves live Google place IDs for later retrieval. The address selected in Transport stays in the current app session and goes to the configured Places backend when searched.

## Trips

Travelers can keep several trips, including more than one to the same city. A trip can have dates; its days then follow the dates and show them, such as "Day 2 · Tue, Dec 15". Without dates, travelers add and remove days themselves. Stops can be reordered within a day and moved to the day before or after. Shortening a trip's dates moves stops from removed days to the last day instead of deleting them. **Suggest a plan** fills a trip's open spots. The traveler picks interests and stops per day, reviews the suggestions by day, and confirms before anything is added. Existing stops are never moved or removed. Suggestions favor well-rated places with many reviews and group nearby places on the same day. On dated trips with live hours, a place regularly closed on a day is scheduled on another day. Without a connected service, suggestions come from the sample guide.

**Open now** in Explore and Map shows only places Google reports as open at the moment. Sample places have no hours, so the filter turns on with live search.

Trips are stored on the device under `wayfarer-trips-v2`. Itineraries saved by version 1 are converted on first launch, and the version 1 data stays in place as a backup.

## Lodging and rides

Hotels open Booking.com with destination, dates, and adult count. Dates are chosen from a calendar and default to the current trip's dates. To earn commission on hotel bookings, join the Booking.com affiliate program and set `EXPO_PUBLIC_BOOKING_AID` to your affiliate ID; links then include it as `aid`. Airbnb opens the corresponding search. Availability and prices are shown by the provider. Stays currently use outbound searches; adding in-app inventory requires approved access to a suitable provider. Uber and Lyft reservations are deferred.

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
