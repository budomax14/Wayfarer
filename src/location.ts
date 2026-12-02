/** The traveler's position, asked for only when a screen that needs it is opened ("while using the app"). */
import { useCallback, useRef, useState } from 'react';
import { Alert, Linking } from 'react-native';
import * as Location from 'expo-location';
import { distance, Point } from './travel';

export type LocationState = {
  state: 'checking' | 'asking' | 'locating' | 'ready' | 'denied' | 'off' | 'error'; point?: Point; canAsk?: boolean;
};
const toPoint = (l: Location.LocationObject): Point => ({ latitude: l.coords.latitude, longitude: l.coords.longitude });

export function useDeviceLocation() {
  const [loc, setLoc] = useState<LocationState>({ state: 'checking' });
  const last = useRef<Point | undefined>(undefined);
  /** Finds the position, asking for permission first when `ask` is true. Resolves to false when it can't. */
  const locate = useCallback(async (ask: boolean) => {
    try {
      let permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted && ask && permission.canAskAgain) {
        setLoc(old => ({ ...old, state: 'asking' }));
        permission = await Location.requestForegroundPermissionsAsync();
      }
      if (!permission.granted) { setLoc(old => ({ ...old, state: 'denied', canAsk: permission.canAskAgain })); return false; }
      if (!(await Location.hasServicesEnabledAsync())) { setLoc(old => ({ ...old, state: 'off' })); return false; }
      setLoc(old => ({ ...old, state: 'locating' }));
      const quick = await Location.getLastKnownPositionAsync({ maxAge: 5 * 60000, requiredAccuracy: 500 });
      if (quick) { last.current = toPoint(quick); setLoc({ state: 'ready', point: last.current }); }
      const fresh = toPoint(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
      // Keep the quick position when the precise one is close by, so searches don't run twice.
      if (!last.current || distance(last.current, fresh) >= 0.2) last.current = fresh;
      setLoc({ state: 'ready', point: last.current });
      return true;
    } catch {
      setLoc(old => ({ state: old.point ? 'ready' : 'error', point: old.point }));
      return Boolean(last.current);
    }
  }, []);
  /** Explains how to turn location back on when the traveler declined earlier and the system won't ask again. */
  const blocked = loc.state === 'denied' && loc.canAsk === false;
  const openSettings = () => Alert.alert('Location is off for Wayfarer', 'Allow location access in Settings to search near you.', [
    { text: 'Not now', style: 'cancel' }, { text: 'Open Settings', onPress: () => void Linking.openSettings() },
  ]);
  return { loc, locate, blocked, openSettings };
}
