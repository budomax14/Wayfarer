/**
 * Opens a web page in the in-app browser sheet (Safari View Controller on iOS, Chrome Custom Tabs on Android),
 * so travelers see hotel prices, tickets and websites without leaving Wayfarer. The sheet shares the system
 * browser's sign-ins and saved cards, and affiliate links (such as the Booking.com `aid`) still count.
 * Map and phone links should keep using Linking so they open in the Maps or Phone app.
 */
import { Alert, Linking } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

const green = '#123b34';

export async function openInApp(url?: string) {
  if (!url || !/^https:\/\//i.test(url)) return;
  try {
    await WebBrowser.openBrowserAsync(url, {
      controlsColor: green, toolbarColor: '#ffffff', dismissButtonStyle: 'close',
      enableBarCollapsing: true, showTitle: true,
    });
  } catch {
    // No in-app browser available (rare): fall back to the default browser.
    void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
  }
}
