# Prompt to paste into Claude

Continue building Wayfarer from the source files in this ZIP. I want an original mobile app I can release on the Apple App Store and Google Play. Keep the React Native and Expo stack and preserve the existing design and working features. I have an Apple developer account and want an iPhone version I can install through TestFlight. I also want an Android version for Google Play internal testing.

Start by inspecting the project, running its existing checks, and identifying what already works. Then edit the files and give me the complete updated project as a ZIP. Keep a credential-free demo with Toronto, Niagara Falls, and New York so I can try the full planning flow. Label sample data as sample data.

## What travelers need

- Search worldwide cities and browse attractions, museums, food, and outdoor places. Show addresses, review counts, ratings, current open status, and closing times in the destination's local time. Handle holidays, overnight hours, and places with incomplete hours. Add an Open Now filter and show why each recommendation makes sense.
- Show an interactive map with place pins, nearby transit options, and directions from the traveler's optional hotel or stay location. Find the nearest bus stops, train or subway stations, and car rentals separately. Label straight-line distance and use an official routing provider for walking distances and travel time where feasible.
- Create a trip with dates and add, reorder, move, and remove stops across itinerary days. Suggest a practical itinerary using chosen interests, opening hours, and distance. Protect user changes and make saved trips easy to reopen.
- Search for lodging using destination, check-in, check-out, and number of travelers. Keep the Booking.com and Airbnb handoffs until approved provider access exists. Add an in-app results adapter that accepts authorized inventory later. Show prices and availability only if a production provider returns them.
- Keep Uber and Lyft reservations deferred. Leave an integration point for each using supported partner access or links, pending my future instructions.

## Implementation and delivery

Keep provider secrets on the server and identify mobile keys that need bundle ID or package and SHA restrictions. Validate inputs and handle network errors, zero matches, permissions, accessibility, and small screens. Set up production API deployment, rate limits, a privacy policy template, EAS build profiles and signing steps. Use dependencies compatible with the installed Expo SDK. Include a clear setup guide, an environment variable example without secret values, and device test instructions. Report exactly what you verified and what requires my provider credentials or store account. Avoid claiming that any production service or store build has been configured unless it has actually been tested.
