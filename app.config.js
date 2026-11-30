export default {
  name: 'Wayfarer',
  slug: 'wayfarer-travel',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  ios: { bundleIdentifier: 'com.wayfarertravel.app', supportsTablet: true },
  android: { package: 'com.wayfarertravel.app' },
  icon: './assets/icon.png',
  plugins: [
    'expo-font',
    ...((process.env.ANDROID_MAPS_KEY || process.env.IOS_MAPS_KEY) ? [
      ['react-native-maps', {
        androidGoogleMapsApiKey: process.env.ANDROID_MAPS_KEY,
        iosGoogleMapsApiKey: process.env.IOS_MAPS_KEY,
      }],
    ] : []),
  ],
  extra: {
    androidMapEnabled: Boolean(process.env.ANDROID_MAPS_KEY),
    iosGoogleMapEnabled: Boolean(process.env.IOS_MAPS_KEY),
  },
};
