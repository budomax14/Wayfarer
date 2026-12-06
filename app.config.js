export default {
  name: 'Wayfarer',
  slug: 'wayfarer-travel',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  ios: {
    bundleIdentifier: 'com.robuddeus.wayfarer', supportsTablet: true,
    // The app only uses standard HTTPS, which is exempt from export compliance; skips the question on each upload.
    config: { usesNonExemptEncryption: false },
  },
  android: { package: 'com.robuddeus.wayfarer' },
  icon: './assets/icon.png',
  plugins: [
    'expo-font',
    'expo-image',
    // Local notifications only (departure reminders, disruption alerts). No push service is used.
    'expo-notifications',
    ['expo-location', {
      locationWhenInUsePermission: 'Wayfarer uses your location to find restaurants near you and show how far away they are.',
      isIosBackgroundLocationEnabled: false, isAndroidBackgroundLocationEnabled: false,
    }],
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
    eas: { projectId: 'a3e90b29-5648-456a-9f78-073b3b942376' },
  },
};
