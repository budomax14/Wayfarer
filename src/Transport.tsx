/**
 * Getting around: nearby stops with live or scheduled departures, a route planner, car rentals, and alerts
 * for saved routes.
 *
 * Every departure is labeled Live (from an agency's realtime feed) or Scheduled (from its timetable). Stops that
 * only Google knows about have no departure board; the app says so instead of guessing. Car rental vehicles and
 * prices appear only from an authorized rental partner. Uber and Lyft are placeholders for a future integration.
 */
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { addDays, apiUrl, Destination, distance, mapSearch, Place, Point, request, todayString } from './travel';
import { useDeviceLocation } from './location';
import { CoverImage, LazyScrollView, PhotoCredit, useCover } from './photos';
import { DateField } from './DatePicker';
import { Button, Chip, ChipRow, RatingLine, StatusLine } from './Dining';
import { formatMiles, distanceMiles, phoneLink, Restaurant } from './restaurants';
import {
  clock, countdown, decodePolyline, delayText, Departure, Departures, directionsTo, formatMeters, formatSeconds, googleTravelMode,
  LIVE_REFRESH_MS, Line, modeIcon, money, ProviderInfo, RENTAL_RADII, ROUTE_SORTS, RouteOption, RouteSort, ServiceAlert, sortRoutes,
  Stop, STOP_MODES, STOP_RADII, StopMode, Trip, updatedText, Vehicle,
} from './transit';

type Icon = keyof typeof Ionicons.glyphMap;
type Section = 'Nearby' | 'Plan' | 'Rentals' | 'Alerts';
type OriginMode = 'me' | 'stay' | 'destination';
/** A saved route. Google places are stored by place ID only; sample places are ours and stored whole. */
type SavedRoute = { id: string; from: 'me' | { id: string; example?: Place }; to: { id: string; example?: Place }; created: number };
type RouteCheck = { best?: RouteOption; alerts: ServiceAlert[]; alternatives: RouteOption[]; checked: number; error?: string };
type Offer = {
  id: string; provider: string; vehicle: string; category?: string; image?: string; transmission?: string; passengers?: number; bags?: number;
  pickup?: { name?: string; address?: string }; dropoff?: { name?: string; address?: string };
  daily?: { currency: string; amount: number }; total?: { currency: string; amount: number }; requirements?: string[]; bookingUrl?: string;
};
export type TransportProps = {
  active: boolean; city: Destination; stay?: Place;
  /** Opens the place picker for a hotel, Airbnb, airport or any address. */
  onSetStay: () => void;
  liveMap: boolean; googleProvider: boolean;
};

const green = '#123b34';
const SAVED_KEY = 'wayfarer-saved-routes-v1';
const SEEN_KEY = 'wayfarer-seen-alerts-v1';
const NOTIFY_KEY = 'wayfarer-disruption-notifications-v1';
const CHECK_EVERY_MS = 5 * 60000;
const PLAN_MODES = ['All', 'Walk', 'Cycle', 'Bus', 'Subway', 'Train', 'Tram', 'Ferry', 'Drive', 'Car rental'];

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

function openUrl(url?: string) {
  if (!url || !/^(https:\/\/|tel:)/i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
}
const domain = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/.*$/, '');
const pointKey = (p?: Point) => p ? p.latitude.toFixed(4) + ',' + p.longitude.toFixed(4) : '';

/** Runs `run` now and every `ms` while enabled and the app is in the foreground. */
function usePoll(run: () => void, ms: number, enabled: boolean, key: string) {
  const ref = useRef(run);
  ref.current = run;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => { ref.current(); timer = setInterval(() => ref.current(), ms); };
    const stop = () => { if (timer) clearInterval(timer); timer = undefined; };
    if (AppState.currentState === 'active') start();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') { if (!timer) start(); } else stop(); });
    return () => { stop(); sub.remove(); };
  }, [enabled, ms, key]);
}
/** The current time, updated every `ms` so countdowns move between refreshes. */
function useNow(ms: number, enabled: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms, enabled]);
  return now;
}
async function notificationsAllowed(ask: boolean) {
  let status = await Notifications.getPermissionsAsync();
  if (!status.granted && ask && status.canAskAgain) status = await Notifications.requestPermissionsAsync();
  if (status.granted && Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('travel', { name: 'Travel alerts', importance: Notifications.AndroidImportance.HIGH });
  }
  return status.granted;
}

// ---- Small pieces ----
function LineBadge({ line, small = false }: { line?: Line; small?: boolean }) {
  if (!line) return null;
  const bg = line.color || '#e7eee2';
  const fg = line.textColor || (line.color ? '#ffffff' : green);
  return <View style={[s.lineBadge, small && s.lineBadgeSmall, { backgroundColor: bg }]} accessible accessibilityLabel={(line.mode ?? 'Line') + ' ' + line.name}>
    <Text style={[s.lineText, small && s.lineTextSmall, { color: fg }]} numberOfLines={1}>{line.name}</Text>
  </View>;
}
function Tag({ text, tone }: { text: string; tone: 'live' | 'scheduled' | 'bad' | 'plain' }) {
  return <View style={[s.tag, tone === 'live' ? s.tagLive : tone === 'bad' ? s.tagBad : tone === 'scheduled' ? s.tagScheduled : s.tagPlain]}>
    {tone === 'live' && <View style={s.liveDot} />}
    <Text style={[s.tagText, tone === 'live' ? s.tagTextLive : tone === 'bad' ? s.tagTextBad : s.tagTextPlain]}>{text}</Text>
  </View>;
}
function Notice({ icon, children, tone = 'plain', action }: { icon: Icon; children: ReactNode; tone?: 'plain' | 'bad'; action?: ReactNode }) {
  return <View style={[s.notice, tone === 'bad' && s.noticeBad]}>
    <Ionicons name={icon} size={18} color={tone === 'bad' ? '#a33535' : green} />
    <Text style={[tone === 'bad' ? s.error : s.muted, s.flex]}>{children}</Text>
    {action}
  </View>;
}
function AlertCard({ alert }: { alert: ServiceAlert }) {
  const [open, setOpen] = useState(false);
  return <Pressable accessibilityRole="button" onPress={() => setOpen(o => !o)} style={s.alert}>
    <View style={s.inline}>
      <Ionicons name="warning" size={17} color="#b5651d" />
      {alert.lines.slice(0, 6).map((l, i) => <LineBadge key={i} line={l} small />)}
      <Text style={[s.alertTitle, s.flex]}>{alert.title}</Text>
    </View>
    {!!alert.detail && <Text style={s.body} numberOfLines={open ? undefined : 3}>{alert.detail}</Text>}
    <Text style={s.faint}>{alert.provider}{alert.effect ? ' · ' + alert.effect : ''}</Text>
    {!!alert.url && open && <Pressable onPress={() => openUrl(alert.url)}><Text style={s.link}>More from the agency</Text></Pressable>}
  </Pressable>;
}
function StopRow({ stop, walk, onPress }: { stop: Stop; walk?: number; onPress: () => void }) {
  const live = stop.capabilities.live, scheduled = stop.capabilities.schedule;
  return <Pressable accessibilityRole="button" onPress={onPress} style={s.row}>
    <View style={s.rowIcon}><Ionicons name={modeIcon(stop.modes[0])} size={22} color={green} /></View>
    <View style={s.flex}>
      <Text style={s.rowTitle} numberOfLines={2}>{stop.title}</Text>
      {!!stop.subtitle && <Text style={s.muted}>{stop.subtitle}</Text>}
      {!!stop.lines?.length && <View style={s.badges}>{stop.lines.slice(0, 10).map((l, i) => <LineBadge key={i} line={l} small />)}
        {stop.lines.length > 10 && <Text style={s.faint}>+{stop.lines.length - 10}</Text>}</View>}
      <View style={s.inline}>
        {stop.distanceKm !== undefined && <Text style={s.travel}>{formatMiles(stop.distanceKm / 1.609344)}</Text>}
        {walk !== undefined && <><Ionicons name="walk-outline" size={14} color="#45633d" /><Text style={s.travel}>{formatSeconds(walk)}</Text></>}
        {stop.wheelchair === 'yes' && <Ionicons name="accessibility" size={14} color="#1f5fa8" accessibilityLabel="Wheelchair accessible" />}
        {live ? <Tag text="Live" tone="live" /> : scheduled ? <Tag text="Timetable" tone="scheduled" /> : null}
      </View>
      <Text style={s.faint}>{stop.providerName}</Text>
    </View>
    <Ionicons name="chevron-forward" size={17} color="#61736c" />
  </Pressable>;
}
function RouteCard({ option, onPress }: { option: RouteOption; onPress: () => void }) {
  const lines = option.steps.filter(step => step.line);
  return <Pressable accessibilityRole="button" onPress={onPress} style={s.route}>
    <View style={s.routeTop}>
      <View style={s.rowIcon}><Ionicons name={modeIcon(option.mode)} size={22} color={green} /></View>
      <View style={s.flex}>
        <Text style={s.rowTitle}>{option.mode === 'Cycle' ? 'Cycling' : option.mode === 'Walk' ? 'Walking' : option.mode === 'Drive' ? 'Driving' : option.mode}</Text>
        <Text style={s.muted}>{formatMeters(option.meters)}
          {option.leave ? ' · Leave ' + clock(option.leave) + ' · Arrive ' + clock(option.arrive!) : ''}</Text>
      </View>
      <Text style={s.duration}>{formatSeconds(option.seconds)}</Text>
    </View>
    {!!lines.length && <View style={s.badges}>
      {option.steps.map((step, i) => step.line ? <LineBadge key={i} line={step.line} small /> :
        step.mode === 'Walk' && step.seconds >= 60 ? <View key={i} style={s.walkChip}><Ionicons name="walk" size={12} color="#526660" /><Text style={s.faint}>{Math.round(step.seconds / 60)}</Text></View> : null)}
    </View>}
    <View style={s.inline}>
      {!!lines.length && <Text style={s.travel}>{option.transfers ? option.transfers + (option.transfers === 1 ? ' transfer' : ' transfers') : 'No transfers'}</Text>}
      {!!lines.length && <Text style={s.travel}>· {formatSeconds(option.walkSeconds)} walking</Text>}
      {option.fare ? <Text style={s.travel}>· {money(option.fare)}</Text> :
        option.mode === 'Walk' || option.mode === 'Cycle' ? null : <Text style={s.faint}>· {option.mode === 'Car rental' ? 'Rental price from provider' : 'Cost not provided'}</Text>}
    </View>
    {lines.length > 0 && <Tag text="Scheduled · Google transit" tone="scheduled" />}
  </Pressable>;
}
function RentalCard({ r, origin, onPress }: { r: Restaurant; origin: Point; onPress?: () => void }) {
  const cover = useCover(r);
  const call = phoneLink(r);
  return <View style={s.card}>
    <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={s.cardPhoto}>
      <CoverImage {...cover} width={800} icon="car-outline" label={'Photo of ' + r.title} />
    </View>
    <View style={s.cardBody}>
      <PhotoCredit photo={cover.photo} />
      <Text style={s.cardTitle}>{r.title}</Text>
      <RatingLine r={r} />
      <StatusLine r={r} />
      <Text style={s.travel}>{formatMiles(distanceMiles(origin, r.point))} away</Text>
      {!!r.address && <Text style={s.muted}>{r.address}</Text>}
      <View style={s.buttonRow}>
        {!!r.website && <Pressable accessibilityRole="link" onPress={() => openUrl(r.website)} style={s.smallButton}>
          <Ionicons name="globe-outline" size={15} color="#fff" /><Text style={s.smallButtonText}>Book on {domain(r.website)}</Text></Pressable>}
        {!!call && <Pressable accessibilityRole="link" onPress={() => openUrl(call)} style={[s.smallButton, s.smallSecondary]}>
          <Ionicons name="call-outline" size={15} color={green} /><Text style={s.smallSecondaryText}>{r.phone ?? 'Call'}</Text></Pressable>}
        <Pressable accessibilityRole="link" onPress={() => openUrl(directionsTo(r.point, 'driving', undefined, r.id))} style={[s.smallButton, s.smallSecondary]}>
          <Ionicons name="navigate-outline" size={15} color={green} /><Text style={s.smallSecondaryText}>Directions</Text></Pressable>
      </View>
      {!!onPress && <Pressable onPress={onPress}><Text style={s.link}>Check vehicles here</Text></Pressable>}
    </View>
  </View>;
}

// ---- Screen ----
export function Transport({ active, city, stay, onSetStay, liveMap, googleProvider }: TransportProps) {
  const insets = useSafeAreaInsets();
  const { loc, locate, blocked, openSettings } = useDeviceLocation();
  const [started, setStarted] = useState(false);
  const [section, setSection] = useState<Section>('Nearby');
  const [mode, setMode] = useState<OriginMode>('me');
  const origin: Point | undefined = mode === 'me' ? loc.point : mode === 'stay' ? stay?.point : city.point;
  const originKey = pointKey(origin);
  const originLabel = mode === 'me' ? 'you' : mode === 'stay' ? (stay?.title ?? 'your stay') : city.title;

  useEffect(() => {
    if (!active || started) return;
    setStarted(true);
    void locate(true).then(ok => { if (!ok) setMode(m => m === 'me' ? 'destination' : m); });
  }, [active, started, locate]);
  function chooseMe() {
    if (blocked) { openSettings(); return; }
    setMode('me');
    void locate(!loc.point).then(ok => { if (!ok) setMode('destination'); });
  }
  function chooseStay() { setMode('stay'); if (!stay) onSetStay(); }

  // ---- Nearby stops ----
  const [radius, setRadius] = useState<number>(0.5);
  const [stopMode, setStopMode] = useState<StopMode>('All');
  const [view, setView] = useState<'list' | 'map'>('list');
  const [nearby, setNearby] = useState<{ stops: Stop[]; providers: ProviderInfo[]; unavailable: string[] }>();
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyError, setNearbyError] = useState('');
  const [walks, setWalks] = useState<Record<string, number>>({});
  const [retry, setRetry] = useState(0);
  const nearbyKey = [originKey, radius, stopMode, retry].join('|');
  const lastNearby = useRef('');
  useEffect(() => {
    if (!apiUrl || !origin || !started || !active || section !== 'Nearby' || lastNearby.current === nearbyKey) return;
    lastNearby.current = nearbyKey;
    const controller = new AbortController();
    setNearbyLoading(true); setNearbyError(''); setNearby(undefined); setWalks({});
    request<{ stops: Stop[]; providers: ProviderInfo[]; unavailable: string[] }>('/transit/nearby', { point: origin, radius, mode: stopMode }, controller.signal)
      .then(result => {
        setNearby(result);
        const first = result.stops.slice(0, 25);
        // Walking times for the nearest stops (Routes API). Without it, straight-line distance is shown.
        if (first.length) {
          request<{ available: boolean; times: Record<string, { walk?: number }> }>('/routes', { origin, places: first.map(st => ({ id: st.id, point: st.point })) }, controller.signal)
            .then(r => setWalks(Object.fromEntries(Object.entries(r.times).filter(([, t]) => t.walk !== undefined).map(([id, t]) => [id, t.walk!]))))
            .catch(() => { /* distance only */ });
        }
      })
      .catch(error => { if (!controller.signal.aborted) { setNearbyError(error.message); lastNearby.current = ''; } })
      .finally(() => { if (!controller.signal.aborted) setNearbyLoading(false); });
    return () => { controller.abort(); if (lastNearby.current === nearbyKey) lastNearby.current = ''; };
  }, [nearbyKey, started, active, section]);

  // ---- Stop details with live departures ----
  const [stop, setStop] = useState<Stop>();
  const [board, setBoard] = useState<Departures>();
  const [boardError, setBoardError] = useState('');
  const [boardLoading, setBoardLoading] = useState(false);
  const [tripRef, setTripRef] = useState<{ provider: string; trip: string; line?: Line }>();
  const [trip, setTrip] = useState<Trip>();
  const [tripError, setTripError] = useState('');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const stopRef = useRef<string | undefined>(undefined);
  stopRef.current = stop?.id;
  const tripKey = useRef<string | undefined>(undefined);
  tripKey.current = tripRef?.trip;
  const hasBoard = Boolean(stop && (stop.capabilities.live || stop.capabilities.schedule));
  const now = useNow(15000, Boolean(stop));
  function openStop(st: Stop) {
    setStop(st); setBoard(undefined); setBoardError(''); setTripRef(undefined); setTrip(undefined); setVehicles([]);
    setBoardLoading(st.capabilities.live || st.capabilities.schedule);
  }
  usePoll(() => {
    if (!stop) return;
    const id = stop.id;
    request<Departures>('/transit/departures', { stop: id }).then(result => {
      if (id !== stopRef.current) return;
      setBoard(result); setBoardError('');
    }).catch(error => { if (id === stopRef.current) setBoardError(error.message); })
      .finally(() => { if (id === stopRef.current) setBoardLoading(false); });
  }, LIVE_REFRESH_MS, hasBoard && !tripRef, stop?.id ?? '');
  usePoll(() => {
    if (!tripRef) return;
    const key = tripRef.trip;
    request<Trip>('/transit/trip', { provider: tripRef.provider, trip: tripRef.trip })
      .then(result => { if (tripKey.current === key) { setTrip(result); setTripError(''); } })
      .catch(error => { if (tripKey.current === key) setTripError(error.message); });
  }, LIVE_REFRESH_MS, Boolean(tripRef), tripRef?.trip ?? '');
  usePoll(() => {
    if (!stop) return;
    const id = stop.id;
    request<{ vehicles: Vehicle[] }>('/transit/vehicles', { provider: stop.provider }).then(result => {
      if (id !== stopRef.current) return;
      const lineIds = new Set((stop.lines ?? []).map(l => l.id));
      setVehicles(result.vehicles.filter(v => v.line?.id && lineIds.has(v.line.id)).filter(v => distance(v.point, stop.point) < 15).slice(0, 80));
    }).catch(() => { /* positions are optional */ });
  }, LIVE_REFRESH_MS, Boolean(stop?.capabilities.vehicles && liveMap), stop?.id ?? '');

  // ---- Route planner ----
  const [destQuery, setDestQuery] = useState('');
  const [destOptions, setDestOptions] = useState<Place[]>();
  const [destSearching, setDestSearching] = useState(false);
  const [dest, setDest] = useState<Place>();
  const [plan, setPlan] = useState<{ options: RouteOption[]; planned: number }>();
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState('');
  const [routeSort, setRouteSort] = useState<RouteSort>('Fastest');
  const [planMode, setPlanMode] = useState('All');
  const [route, setRoute] = useState<RouteOption>();
  useEffect(() => {
    const q = destQuery.trim();
    if (!apiUrl || q.length < 3 || dest?.title === q) { setDestSearching(false); return; }
    const controller = new AbortController();
    setDestSearching(true);
    const timer = setTimeout(() => {
      request<Place[]>('/address', { query: q }, controller.signal).then(setDestOptions)
        .catch(error => { if (!controller.signal.aborted) setPlanError(error.message); })
        .finally(() => { if (!controller.signal.aborted) setDestSearching(false); });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [destQuery]);
  const runPlan = useCallback(async (from: Point | undefined, to: Place | undefined) => {
    if (!from || !to) return;
    setPlanLoading(true); setPlanError(''); setPlan(undefined);
    try { setPlan(await request('/transit/plan', { origin: from, destination: to.point })); } catch (error) { setPlanError((error as Error).message); }
    finally { setPlanLoading(false); }
  }, []);
  useEffect(() => { if (dest && origin) void runPlan(origin, dest); }, [dest?.id, originKey]);
  const shownRoutes = useMemo(() => plan ? sortRoutes(plan.options.filter(o => planMode === 'All' || o.mode === planMode || o.modes.includes(planMode)), routeSort) : [], [plan, planMode, routeSort]);
  const availableModes = useMemo(() => PLAN_MODES.filter(m => m === 'All' || plan?.options.some(o => o.mode === m || o.modes.includes(m))), [plan]);

  // ---- Car rentals ----
  const [rentalRadius, setRentalRadius] = useState<number>(5);
  const [rentals, setRentals] = useState<Restaurant[]>();
  const [rentalToken, setRentalToken] = useState<string | null>(null);
  const [rentalLoading, setRentalLoading] = useState(false);
  const [rentalError, setRentalError] = useState('');
  const [pickup, setPickup] = useState('');
  const [dropoff, setDropoff] = useState('');
  const [offers, setOffers] = useState<{ configured: boolean; offers: Offer[]; providers?: string[] }>();
  const [offersLoading, setOffersLoading] = useState(false);
  const rentalKey = originKey + '|' + rentalRadius;
  const lastRental = useRef('');
  async function loadRentals(more: boolean) {
    if (!origin) return;
    const key = rentalKey;
    setRentalLoading(true); setRentalError('');
    try {
      const result = await request<{ places: Restaurant[]; pageToken: string | null }>('/rentals', { point: origin, radius: rentalRadius, ...(more && rentalToken ? { pageToken: rentalToken } : {}) });
      if (key !== lastRental.current) return;
      setRentals(old => {
        const list = more && old ? [...old] : [];
        for (const r of result.places) if (!list.some(x => x.id === r.id)) list.push(r);
        return list.sort((a, b) => distance(origin, a.point) - distance(origin, b.point));
      });
      setRentalToken(result.pageToken);
    } catch (error) {
      if (key === lastRental.current) setRentalError((error as Error).message);
    } finally {
      if (key === lastRental.current) setRentalLoading(false);
    }
  }
  useEffect(() => {
    if (!apiUrl || !origin || !active || section !== 'Rentals' || lastRental.current === rentalKey) return;
    lastRental.current = rentalKey;
    setRentals(undefined); setRentalToken(null);
    void loadRentals(false);
  }, [rentalKey, active, section]);
  async function checkOffers() {
    if (!origin || !pickup || !dropoff || dropoff <= pickup) { Alert.alert('Choose dates', 'Pick a pickup date and a later return date.'); return; }
    setOffersLoading(true);
    try { setOffers(await request('/rentals/offers', { point: origin, pickup, dropoff })); } catch (error) { Alert.alert('Availability unavailable', (error as Error).message); }
    finally { setOffersLoading(false); }
  }

  // ---- Saved routes, disruption alerts and reminders ----
  const [saved, setSaved] = useState<SavedRoute[]>([]);
  const [places, setPlaces] = useState<Record<string, Place>>({});
  const [checks, setChecks] = useState<Record<string, RouteCheck>>({});
  const [checking, setChecking] = useState(false);
  const [notify, setNotify] = useState(false);
  const [reminders, setReminders] = useState<Notifications.NotificationRequest[]>([]);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    AsyncStorage.multiGet([SAVED_KEY, SEEN_KEY, NOTIFY_KEY]).then(([[, rawSaved], [, rawSeen], [, rawNotify]]) => {
      const list = rawSaved ? JSON.parse(rawSaved) : [];
      if (Array.isArray(list)) setSaved(list.filter(r => r && typeof r.id === 'string' && r.to && typeof r.to.id === 'string').slice(0, 10));
      const ids = rawSeen ? JSON.parse(rawSeen) : [];
      if (Array.isArray(ids)) seen.current = new Set(ids.filter((id: unknown) => typeof id === 'string').slice(-300));
      setNotify(rawNotify === '1');
    }).catch(() => { /* start empty */ });
  }, []);
  const persistSaved = (list: SavedRoute[]) => {
    setSaved(list);
    AsyncStorage.setItem(SAVED_KEY, JSON.stringify(list)).catch(() => Alert.alert('Not saved', 'Saved routes could not be stored on this device.'));
  };
  const placeFor = useCallback(async (ref: { id: string; example?: Place }): Promise<Place | undefined> => {
    if (ref.example) return ref.example;
    if (places[ref.id]) return places[ref.id];
    const place = await request<Place>('/place/' + encodeURIComponent(ref.id));
    setPlaces(old => ({ ...old, [place.id]: place }));
    return place;
  }, [places]);
  function saveRoute() {
    if (!dest) return;
    const fromRef: SavedRoute['from'] = mode === 'me' ? 'me' : mode === 'stay' && stay ? { id: stay.id, example: stay.example ? stay : undefined } :
      { id: city.id, example: city.example ? city : undefined };
    if (saved.length >= 10) { Alert.alert('Saved routes are full', 'Remove a saved route to add another.'); return; }
    setPlaces(old => ({ ...old, [dest.id]: dest }));
    persistSaved([...saved, { id: Date.now().toString(36), from: fromRef, to: { id: dest.id, example: dest.example ? dest : undefined }, created: Date.now() }]);
    Alert.alert('Route saved', 'Wayfarer will check it for delays and disruptions while the app is open.');
  }
  const checkSaved = useCallback(async () => {
    if (!apiUrl || !saved.length) return;
    setChecking(true);
    const results: Record<string, RouteCheck> = {};
    const fresh: ServiceAlert[] = [];
    for (const r of saved) {
      try {
        const from = r.from === 'me' ? loc.point : (await placeFor(r.from))?.point;
        const to = (await placeFor(r.to))?.point;
        if (!from || !to) { results[r.id] = { alerts: [], alternatives: [], checked: Date.now(), error: r.from === 'me' ? 'Your location is needed to check this route.' : 'Place details unavailable.' }; continue; }
        const result = await request<{ options: RouteOption[] }>('/transit/plan', { origin: from, destination: to, only: 'transit' });
        const options = sortRoutes(result.options, 'Fastest');
        const best = options[0];
        const lineNames = best ? best.steps.flatMap(st => st.line ? [st.line.name, ...(st.line.long ? [st.line.long] : [])] : []) : [];
        const found = lineNames.length ? (await request<{ alerts: ServiceAlert[] }>('/transit/alerts', { point: from, lines: lineNames })).alerts : [];
        const affected = new Set(found.flatMap(a => a.lines.map(l => l.name.toLowerCase())));
        const alternatives = found.length ? options.slice(1).filter(o => !o.steps.some(st => st.line && affected.has(st.line.name.toLowerCase()))).slice(0, 3) : [];
        results[r.id] = { best, alerts: found, alternatives, checked: Date.now() };
        fresh.push(...found.filter(a => !seen.current.has(a.id)));
      } catch (error) {
        results[r.id] = { alerts: [], alternatives: [], checked: Date.now(), error: (error as Error).message };
      }
    }
    setChecks(results);
    setChecking(false);
    if (fresh.length) {
      fresh.forEach(a => seen.current.add(a.id));
      void AsyncStorage.setItem(SEEN_KEY, JSON.stringify([...seen.current].slice(-300)));
      if (notify && await notificationsAllowed(false)) {
        await Notifications.scheduleNotificationAsync({
          content: { title: 'Disruption on a saved route', body: fresh[0].title + (fresh.length > 1 ? ' (+' + (fresh.length - 1) + ' more)' : ''), data: { kind: 'disruption' } },
          trigger: null,
        });
      }
    }
  }, [saved, loc.point, placeFor, notify]);
  // Saved routes are checked when Transport is first opened and every 5 minutes while the app is open.
  usePoll(() => { void checkSaved(); }, CHECK_EVERY_MS, started && saved.length > 0, saved.map(r => r.id).join(',') + '|' + pointKey(loc.point));
  async function toggleNotify() {
    if (!notify && !(await notificationsAllowed(true))) {
      Alert.alert('Notifications are off', 'Allow notifications for Wayfarer in Settings to get disruption alerts.', [
        { text: 'Not now', style: 'cancel' }, { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    setNotify(!notify);
    void AsyncStorage.setItem(NOTIFY_KEY, notify ? '0' : '1');
  }
  const loadReminders = useCallback(async () => {
    try {
      const all = await Notifications.getAllScheduledNotificationsAsync();
      setReminders(all.filter(n => (n.content.data as { kind?: string } | undefined)?.kind === 'departure'));
    } catch { setReminders([]); }
  }, []);
  useEffect(() => { if (active && section === 'Alerts') void loadReminders(); }, [active, section, loadReminders]);
  async function remind(option: RouteOption, lead: number) {
    if (!option.leave) return;
    const at = option.leave - lead * 60000;
    if (at <= Date.now() + 30000) { Alert.alert('Too late for this reminder', 'This departure is sooner than ' + lead + ' minutes from now.'); return; }
    if (!(await notificationsAllowed(true))) { Alert.alert('Notifications are off', 'Allow notifications for Wayfarer in Settings to get departure reminders.'); return; }
    const first = option.steps.find(st => st.line);
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Time to leave' + (dest ? ' for ' + dest.title : ''),
        body: first ? 'Leave in ' + lead + ' min to catch the ' + first.line!.name + (first.from ? ' from ' + first.from : '') + ' (scheduled ' + clock(Date.parse(first.departure ?? '') || option.leave) + '). Check live times before you go.' :
          'Leave in ' + lead + ' min.',
        data: { kind: 'departure' },
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(at) },
    });
    Alert.alert('Reminder set', 'Wayfarer will remind you at ' + clock(at) + '.');
    void loadReminders();
  }

  // ---- Rendering ----
  const sectionTabs = <View style={s.segment} accessibilityRole="tablist">
    {([['Nearby', 'location-outline'], ['Plan', 'git-branch-outline'], ['Rentals', 'key-outline'], ['Alerts', 'notifications-outline']] as [Section, Icon][]).map(([value, icon]) =>
      <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: section === value }} onPress={() => setSection(value)}
        style={[s.segmentItem, section === value && s.segmentOn]}>
        <Ionicons name={icon} size={15} color={section === value ? '#fff' : green} />
        <Text style={section === value ? s.segmentTextOn : s.segmentText}>{value === 'Alerts' && saved.some(r => checks[r.id]?.alerts.length) ? 'Alerts •' : value}</Text>
      </Pressable>)}
  </View>;
  const originChips = <ChipRow>
    <Chip icon="locate-outline" label="Near me" on={mode === 'me'} onPress={chooseMe} />
    <Chip icon="bed-outline" label={stay ? stay.title.slice(0, 24) : 'Hotel, Airbnb or airport'} on={mode === 'stay'} onPress={chooseStay} />
    <Chip icon="location-outline" label={city.title} on={mode === 'destination'} onPress={() => setMode('destination')} />
    {mode === 'stay' && !!stay && <Chip icon="swap-horizontal-outline" label="Change" onPress={onSetStay} />}
  </ChipRow>;
  const locationNotice = mode === 'me' && !loc.point && ['checking', 'asking', 'locating'].includes(loc.state) ?
    <Notice icon="locate-outline">Finding your location…</Notice> :
    mode !== 'me' && ['denied', 'off', 'error'].includes(loc.state) && !loc.point ?
      <Notice icon="location-outline" action={<Pressable onPress={chooseMe}><Text style={s.link}>Use my location</Text></Pressable>}>
        {loc.state === 'off' ? 'Location Services are off.' : 'Location access is off.'} Showing {originLabel}.
      </Notice> :
      mode === 'stay' && !stay ? <Notice icon="bed-outline" action={<Pressable onPress={onSetStay}><Text style={s.link}>Choose</Text></Pressable>}>
        Choose your hotel, Airbnb, airport or any address.</Notice> : null;

  if (!apiUrl) {
    return <ScrollView style={s.flex} contentContainerStyle={s.content}>
      <Text style={s.heading}>Getting around</Text>
      <Notice icon="cloud-offline-outline">Nearby stops, live departures, route planning and car rentals need the connected Wayfarer service.</Notice>
      {(['bus stops', 'subway stations', 'train stations', 'ferry terminals', 'car rental'] as const).map(kind =>
        <Button key={kind} secondary icon="open-outline" label={'Find ' + kind + ' near ' + city.title + ' in Google Maps'}
          onPress={() => openUrl(mapSearch(kind + ' near ' + city.point.latitude + ',' + city.point.longitude))} />)}
      <Text style={s.subheading}>Rideshare</Text>
      <Notice icon="car-sport-outline">Uber and Lyft are prepared for a future integration and aren’t available yet.</Notice>
    </ScrollView>;
  }

  const providersLine = nearby && <Text style={s.faint}>
    {nearby.providers.length ? 'Departures from ' + nearby.providers.map(p => p.name).join(', ') + '. ' :
      'No official live feed is connected for this area, so stops come from Google Maps without departure times. '}
    {nearby.unavailable.length ? nearby.unavailable.join(', ') + ' is unavailable right now. ' : ''}
  </Text>;
  const stops = nearby?.stops ?? [];
  const nearbyContent = <>
    {originChips}
    {locationNotice}
    <ChipRow>{STOP_RADII.map(r => <Chip key={r} label={r < 1 ? r + ' mi' : r + ' mi'} on={radius === r} onPress={() => setRadius(r)} />)}</ChipRow>
    <ChipRow>{STOP_MODES.map(m => <Chip key={m} icon={m === 'All' ? 'apps-outline' : modeIcon(m)} label={m} on={stopMode === m} onPress={() => setStopMode(m)} />)}</ChipRow>
    <View style={s.viewSwitch}>
      {(['list', 'map'] as const).map(v => <Chip key={v} icon={v === 'list' ? 'list-outline' : 'map-outline'} label={v === 'list' ? 'List' : 'Map'} on={view === v} onPress={() => setView(v)} />)}
    </View>
    {nearbyLoading && <ActivityIndicator color={green} style={s.spinner} />}
    {!!nearbyError && <Notice icon="alert-circle-outline" tone="bad" action={<Pressable onPress={() => setRetry(n => n + 1)}><Text style={s.link}>Retry</Text></Pressable>}>{nearbyError}</Notice>}
    {providersLine}
    {nearby && !stops.length && <Text style={s.muted}>No {stopMode === 'All' ? 'stops or stations' : stopMode.toLowerCase() + ' stops'} within {radius} mi of {originLabel}. Try a larger radius.</Text>}
    {view === 'map' && !!origin && !!stops.length && (liveMap ? <View style={s.map}>
      <MapView style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined} showsUserLocation={loc.state === 'ready'}
        initialRegion={{ ...origin, latitudeDelta: radius * 0.04, longitudeDelta: radius * 0.04 }} key={nearbyKey} toolbarEnabled={false}>
        {stops.map(st => <Marker key={st.id} coordinate={st.point} title={st.title} description={st.lines?.slice(0, 6).map(l => l.name).join(' · ')}
          pinColor={st.capabilities.live ? '#1d7a46' : st.capabilities.schedule ? '#1f5fa8' : '#7b8a84'} onCalloutPress={() => openStop(st)} />)}
        {mode !== 'me' && <Marker coordinate={origin} title={originLabel} pinColor="#ce7b40" />}
      </MapView>
    </View> : <Notice icon="map-outline">The in-app map needs the Google Maps SDK in this build. The list below shows every stop.</Notice>)}
    {view === 'map' && liveMap && !!stops.length && <Text style={s.faint}>Green pins have live departures, blue pins have timetables. Tap a pin, then its label, for departures.</Text>}
    {(view === 'list' || !liveMap) && stops.map(st => <StopRow key={st.id} stop={st} walk={walks[st.id]} onPress={() => openStop(st)} />)}
  </>;

  const planContent = <>
    <Text style={s.label}>From</Text>
    {originChips}
    {locationNotice}
    <Text style={s.label}>To</Text>
    <View style={s.search}>
      <Ionicons name="search" size={18} color="#61736c" />
      <TextInput value={destQuery} onChangeText={value => { setDestQuery(value); if (dest && value !== dest.title) setDest(undefined); }}
        placeholder="Where are you going?" placeholderTextColor="#64736e" style={s.searchInput} autoCorrect={false} maxLength={200}
        accessibilityLabel="Destination" />
      {!!destQuery && <Pressable accessibilityRole="button" accessibilityLabel="Clear destination" onPress={() => { setDestQuery(''); setDest(undefined); setDestOptions(undefined); setPlan(undefined); }}>
        <Ionicons name="close-circle" size={18} color="#61736c" /></Pressable>}
    </View>
    {destSearching && <ActivityIndicator color={green} />}
    {!dest && destOptions?.map(p => <Pressable key={p.id} accessibilityRole="button" onPress={() => { setDest(p); setDestQuery(p.title); setDestOptions(undefined); }} style={s.option}>
      <Ionicons name="location-outline" size={18} color={green} />
      <View style={s.flex}><Text style={s.rowTitle}>{p.title}</Text>{!!p.address && <Text style={s.muted} numberOfLines={1}>{p.address}</Text>}</View>
    </Pressable>)}
    {!dest && destOptions?.length === 0 && <Text style={s.muted}>No matches. Try a fuller address or place name.</Text>}
    {planLoading && <View style={s.notice}><ActivityIndicator color={green} /><Text style={s.muted}>Comparing walking, cycling, transit and driving…</Text></View>}
    {!!planError && <Notice icon="alert-circle-outline" tone="bad">{planError}</Notice>}
    {!!plan && <>
      <ChipRow>{ROUTE_SORTS.map(v => <Chip key={v} label={v} on={routeSort === v} onPress={() => setRouteSort(v)} />)}</ChipRow>
      <ChipRow>{availableModes.map(m => <Chip key={m} icon={m === 'All' ? 'apps-outline' : modeIcon(m)} label={m} on={planMode === m} onPress={() => setPlanMode(m)} />)}</ChipRow>
      {!plan.options.length && <Text style={s.muted}>Google found no routes between these places.</Text>}
      {shownRoutes.map((o, i) => <RouteCard key={i} option={o} onPress={() => setRoute(o)} />)}
      {routeSort === 'Cheapest' && <Text style={s.faint}>Fares appear only when Google has the agency’s published fare. Routes without a known price are listed last.</Text>}
      <View style={s.inline}>
        <Pressable accessibilityRole="button" onPress={saveRoute} style={[s.smallButton, s.smallSecondary]}>
          <Ionicons name="bookmark-outline" size={15} color={green} /><Text style={s.smallSecondaryText}>Save route for alerts</Text></Pressable>
        <Text style={s.faint}>Planned {clock(plan.planned)}</Text>
      </View>
    </>}
    <Text style={s.subheading}>Rideshare</Text>
    {(['Uber', 'Lyft'] as const).map(name => <View key={name} style={[s.route, s.dimmed]}>
      <View style={s.routeTop}>
        <View style={s.rowIcon}><Ionicons name="car-sport-outline" size={22} color={green} /></View>
        <View style={s.flex}><Text style={s.rowTitle}>{name}</Text><Text style={s.muted}>Prepared for a future integration. Prices and pickup times aren’t available yet.</Text></View>
      </View>
    </View>)}
    <Text style={s.attribution}>Google Maps</Text>
  </>;

  const rentalOrigin = origin ?? city.point;
  const rentalContent = <>
    {originChips}
    {locationNotice}
    <ChipRow>{RENTAL_RADII.map(r => <Chip key={r} label={r + ' mi'} on={rentalRadius === r} onPress={() => setRentalRadius(r)} />)}</ChipRow>
    <View style={s.box}>
      <Text style={s.subheading}>Vehicles and prices</Text>
      <DateField label="Pickup" value={pickup} min={todayString()} onChange={value => { setPickup(value); if (dropoff && value && dropoff <= value) setDropoff(''); setOffers(undefined); }} />
      <DateField label="Return" value={dropoff} min={addDays(pickup || todayString(), 1)} onChange={value => { setDropoff(value); setOffers(undefined); }} />
      <Button icon="car-outline" label={offersLoading ? 'Checking…' : 'Check available vehicles'} onPress={() => void checkOffers()} disabled={offersLoading} />
      {offers && !offers.configured && <Text style={s.muted}>Live vehicles, prices and reservations need an authorized rental partner, and none is connected yet.
        Each agency below links to its own booking site, where availability and prices are confirmed.</Text>}
      {offers?.configured && !offers.offers.length && <Text style={s.muted}>The rental partners returned no vehicles for these dates.</Text>}
      {offers?.offers.map(o => <View key={o.id} style={s.offer}>
        <Text style={s.rowTitle}>{o.vehicle}</Text>
        <Text style={s.muted}>{[o.category, o.transmission, o.passengers && o.passengers + ' seats', o.bags && o.bags + ' bags'].filter(Boolean).join(' · ')}</Text>
        {!!o.daily && <Text style={s.travel}>{money(o.daily)} per day{o.total ? ' · ' + money(o.total) + ' total' : ''}</Text>}
        {!!o.pickup?.name && <Text style={s.faint}>Pickup: {o.pickup.name}{o.dropoff?.name ? ' · Return: ' + o.dropoff.name : ''}</Text>}
        {!!o.requirements?.length && <Text style={s.faint}>{o.requirements.join(' · ')}</Text>}
        <Text style={s.faint}>Quoted by {o.provider}</Text>
        {!!o.bookingUrl && <Button label={'Reserve with ' + o.provider} onPress={() => openUrl(o.bookingUrl)} />}
      </View>)}
    </View>
    <Text style={s.subheading}>Rental agencies near {originLabel}</Text>
    {rentalLoading && !rentals?.length && <ActivityIndicator color={green} style={s.spinner} />}
    {!!rentalError && <Notice icon="alert-circle-outline" tone="bad">{rentalError}</Notice>}
    {rentals?.length === 0 && <Text style={s.muted}>No car rental agencies found within {rentalRadius} mi.</Text>}
    {rentals?.map(r => <RentalCard key={r.id} r={r} origin={rentalOrigin} />)}
    {!!rentalToken && <Button secondary icon="add" label={rentalLoading ? 'Loading…' : 'Load more agencies'} onPress={() => void loadRentals(true)} disabled={rentalLoading} />}
    {!!rentals?.length && <Text style={s.attribution}>Google Maps</Text>}
  </>;

  const alertsContent = <>
    <View style={s.box}>
      <View style={s.inline}>
        <Ionicons name="notifications-outline" size={18} color={green} />
        <Text style={[s.rowTitle, s.flex]}>Disruption notifications</Text>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: notify }} onPress={() => void toggleNotify()} style={[s.switch, notify && s.switchOn]}>
          <View style={[s.knob, notify && s.knobOn]} /></Pressable>
      </View>
      <Text style={s.faint}>Wayfarer checks saved routes when you open it and every 5 minutes while it’s open, and notifies you about new delays, cancellations and disruptions on their lines. It doesn’t check in the background.</Text>
    </View>
    <View style={s.inline}>
      <Text style={[s.subheading, s.flex]}>Saved routes</Text>
      {!!saved.length && <Pressable accessibilityRole="button" onPress={() => void checkSaved()} disabled={checking}><Text style={s.link}>{checking ? 'Checking…' : 'Check now'}</Text></Pressable>}
    </View>
    {!saved.length && <Notice icon="bookmark-outline">Plan a route and tap “Save route for alerts” to watch it for disruptions.</Notice>}
    {saved.map(r => {
      const check = checks[r.id];
      const to = r.to.example ?? places[r.to.id];
      const from = r.from === 'me' ? 'your location' : (r.from.example ?? places[r.from.id])?.title ?? 'saved start';
      return <View key={r.id} style={s.box}>
        <Text style={s.rowTitle}>To {to?.title ?? 'saved place'}</Text>
        <Text style={s.muted}>From {from}</Text>
        {!check && checking && <ActivityIndicator color={green} />}
        {!!check?.error && <Text style={s.error}>{check.error}</Text>}
        {check?.best && <RouteCard option={check.best} onPress={() => setRoute(check.best)} />}
        {check && !check.error && !check.best && <Text style={s.muted}>No public transit route found right now.</Text>}
        {check && !check.error && !!check.best && !check.alerts.length && <View style={s.inline}><Ionicons name="checkmark-circle" size={16} color="#1d7a46" />
          <Text style={s.muted}>{check.best.steps.some(st => st.line) ? 'No reported disruptions on these lines' : 'No transit lines to watch'}</Text></View>}
        {check?.alerts.map(a => <AlertCard key={a.id} alert={a} />)}
        {!!check?.alternatives.length && <><Text style={s.label}>Alternatives avoiding affected lines</Text>
          {check.alternatives.map((o, i) => <RouteCard key={i} option={o} onPress={() => setRoute(o)} />)}</>}
        {!!check && <Text style={s.faint}>Checked {clock(check.checked)} · Alerts come from the agencies connected for this area</Text>}
        <Pressable accessibilityRole="button" onPress={() => persistSaved(saved.filter(x => x.id !== r.id))}><Text style={s.link}>Remove</Text></Pressable>
      </View>;
    })}
    <Text style={s.subheading}>Departure reminders</Text>
    {!reminders.length && <Text style={s.muted}>Open a transit route and choose “Remind me” to get a notification before it’s time to leave.</Text>}
    {reminders.map(n => <View key={n.identifier} style={s.notice}>
      <Ionicons name="alarm-outline" size={18} color={green} />
      <View style={s.flex}><Text style={s.rowTitle}>{n.content.title}</Text><Text style={s.muted}>{n.content.body}</Text></View>
      <Pressable accessibilityRole="button" onPress={() => void Notifications.cancelScheduledNotificationAsync(n.identifier).then(loadReminders)}><Text style={s.link}>Cancel</Text></Pressable>
    </View>)}
  </>;

  return <View style={s.flex}>
    <LazyScrollView style={s.flex} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <Text style={s.heading}>Getting around</Text>
      {sectionTabs}
      {section === 'Nearby' && nearbyContent}
      {section === 'Plan' && planContent}
      {section === 'Rentals' && rentalContent}
      {section === 'Alerts' && alertsContent}
    </LazyScrollView>

    <Modal visible={Boolean(stop)} animationType="slide" onRequestClose={() => tripRef ? setTripRef(undefined) : setStop(undefined)}>
      <View style={[s.shell, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        {stop && <ScrollView contentContainerStyle={s.content}>
          <View style={s.modalHeader}>
            {tripRef ? <Pressable accessibilityRole="button" accessibilityLabel="Back to departures" onPress={() => { setTripRef(undefined); setTrip(undefined); }} style={s.close}>
              <Ionicons name="chevron-back" size={22} color={green} /></Pressable> : null}
            <View style={s.flex}>
              <Text style={s.detailTitle}>{tripRef ? (trip?.line?.name ?? tripRef.line?.name ?? 'Trip') + (trip?.headsign ? ' to ' + trip.headsign : '') : stop.title}</Text>
              {!tripRef && <Text style={s.muted}>{stop.modes.join(' · ')} · {stop.providerName}</Text>}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setStop(undefined)} style={s.close}><Ionicons name="close" size={22} color={green} /></Pressable>
          </View>
          {!tripRef ? <>
            {!!stop.lines?.length && <View style={s.badges}>{stop.lines.map((l, i) => <LineBadge key={i} line={l} />)}</View>}
            <View style={s.inline}>
              {stop.wheelchair === 'yes' && <><Ionicons name="accessibility" size={16} color="#1f5fa8" /><Text style={s.body}>Wheelchair accessible entrance</Text></>}
              {stop.wheelchair === 'no' && <Text style={s.body}>Not wheelchair accessible</Text>}
            </View>
            {!!stop.accessibility?.length && <View style={s.box}><Text style={s.label}>Accessibility (from {stop.providerName})</Text>
              {stop.accessibility.map((a, i) => <Text key={i} style={s.body}>{a.replace(/([a-z])([A-Z])/g, '$1 $2')}</Text>)}</View>}
            <View style={s.buttonRow}>
              <Pressable accessibilityRole="link" onPress={() => openUrl(directionsTo(stop.point, 'walking', mode === 'me' ? undefined : origin))} style={s.smallButton}>
                <Ionicons name="walk-outline" size={15} color="#fff" /><Text style={s.smallButtonText}>Walking directions{origin ? ' · ' + formatMiles(distanceMiles(origin, stop.point)) : ''}</Text></Pressable>
              {!!stop.map && <Pressable accessibilityRole="link" onPress={() => openUrl(stop.map)} style={[s.smallButton, s.smallSecondary]}>
                <Ionicons name="map-outline" size={15} color={green} /><Text style={s.smallSecondaryText}>Google Maps</Text></Pressable>}
            </View>
            {!!board?.alerts.length && <>{board.alerts.map(a => <AlertCard key={a.id} alert={a} />)}</>}
            <View style={s.inline}>
              <Text style={[s.subheading, s.flex]}>Departures</Text>
              {!!board && <Text style={s.faint}>{updatedText(board.updated ?? board.now)}</Text>}
            </View>
            {!hasBoard && <Notice icon="information-circle-outline">No official departure feed is connected for this stop, so Wayfarer can’t show its times. Use the route planner or Google Maps for transit times here.</Notice>}
            {boardLoading && <ActivityIndicator color={green} />}
            {!!boardError && <Notice icon="alert-circle-outline" tone="bad">{boardError}{board ? ' Showing the last update.' : ''}</Notice>}
            {board?.liveError && <Notice icon="cloud-offline-outline">Live predictions are unavailable right now. Times below are scheduled.</Notice>}
            {board && !board.departures.length && <Text style={s.muted}>No departures in the next 3 hours.</Text>}
            {board?.departures.map((d, i) => <DepartureRow key={i} d={d} now={now} timezone={board.timezone}
              onPress={d.tripId && d.live ? () => { setTripRef({ provider: stop.provider, trip: d.tripId!, line: d.line }); setTrip(undefined); setTripError(''); } : undefined} />)}
            {!!board?.departures.length && <View style={s.inline}><Tag text="Live" tone="live" /><Text style={s.faint}>realtime prediction from the agency</Text>
              <Tag text="Scheduled" tone="scheduled" /><Text style={s.faint}>timetable</Text></View>}
            {!!board?.firstLast.length && <View style={s.box}>
              <Text style={s.label}>First and last today (timetable)</Text>
              {board.firstLast.map((f, i) => <View key={i} style={s.inline}><LineBadge line={f.line} small />
                <Text style={s.body}>First {clock(f.first, board.timezone)} · Last {clock(f.last, board.timezone)}</Text></View>)}
            </View>}
            {liveMap && <View style={s.map}>
              <MapView style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined} toolbarEnabled={false}
                initialRegion={{ ...stop.point, latitudeDelta: vehicles.length ? 0.06 : 0.01, longitudeDelta: vehicles.length ? 0.06 : 0.01 }}>
                <Marker coordinate={stop.point} title={stop.title} pinColor="#ce7b40" />
                {vehicles.map((v, i) => <Marker key={v.id ?? i} coordinate={v.point} title={(v.line?.name ?? '') + (v.label ? ' · ' + v.label : '')}
                  description={v.updated ? updatedText(v.updated) : undefined} pinColor={v.line?.color ?? '#1d7a46'} />)}
              </MapView>
            </View>}
            {!!vehicles.length && <Text style={s.faint}>{vehicles.length} live vehicle positions on this stop’s lines.</Text>}
            {stop.provider !== 'google' && !stop.capabilities.vehicles && <Text style={s.faint}>{stop.providerName} doesn’t publish live vehicle positions.</Text>}
            <Text style={s.faint}>Ticket prices: use the route planner, which shows a fare when Google has the agency’s published fare.</Text>
          </> : <>
            {!trip && !tripError && <ActivityIndicator color={green} />}
            {!!tripError && <Notice icon="alert-circle-outline" tone="bad">{tripError}</Notice>}
            {trip && <>
              <View style={s.inline}><Tag text={trip.live ? 'Live' : 'Scheduled'} tone={trip.live ? 'live' : 'scheduled'} /><Text style={s.faint}>{updatedText(trip.updated)}</Text></View>
              {liveMap && (trip.vehicle || trip.stops.some(st => st.point)) && <View style={s.map}>
                <MapView style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined} toolbarEnabled={false}
                  initialRegion={{ ...(trip.vehicle?.point ?? trip.stops.find(st => st.point)!.point!), latitudeDelta: 0.08, longitudeDelta: 0.08 }}>
                  <Polyline coordinates={trip.stops.filter(st => st.point).map(st => st.point!)} strokeColor={trip.line?.color ?? green} strokeWidth={4} />
                  {trip.stops.filter(st => st.point).map(st => <Marker key={st.id} coordinate={st.point!} title={st.title} pinColor="#1f5fa8" />)}
                  {trip.vehicle && <Marker coordinate={trip.vehicle.point} title="Vehicle" pinColor="#1d7a46" />}
                </MapView>
              </View>}
              <Text style={s.subheading}>Upcoming stops</Text>
              {!trip.stops.length && <Text style={s.muted}>The agency isn’t reporting upcoming stops for this trip.</Text>}
              {trip.stops.map((st, i) => <View key={st.id + i} style={s.tripStop}>
                <View style={[s.tripDot, { backgroundColor: trip.line?.color ?? green }]} />
                <Text style={[s.body, s.flex, st.skipped && s.strike]}>{st.title}</Text>
                <Text style={s.travel}>{st.skipped ? 'Skipped' : st.time ? countdown(st.time, now) : ''}</Text>
              </View>)}
            </>}
          </>}
        </ScrollView>}
      </View>
    </Modal>

    <Modal visible={Boolean(route)} animationType="slide" onRequestClose={() => setRoute(undefined)}>
      <View style={[s.shell, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        {route && <ScrollView contentContainerStyle={s.content}>
          <View style={s.modalHeader}>
            <View style={s.flex}><Text style={s.detailTitle}>{formatSeconds(route.seconds)} · {route.mode}</Text>
              <Text style={s.muted}>{formatMeters(route.meters)}{route.leave ? ' · Leave ' + clock(route.leave) + ' · Arrive ' + clock(route.arrive!) : ''}</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setRoute(undefined)} style={s.close}><Ionicons name="close" size={22} color={green} /></Pressable>
          </View>
          {route.fare && <Text style={s.travel}>Fare {money(route.fare)} (published fare from Google; check with the agency)</Text>}
          {route.mode === 'Car rental' && <Notice icon="key-outline" action={<Pressable onPress={() => { setRoute(undefined); setSection('Rentals'); }}><Text style={s.link}>Find agencies</Text></Pressable>}>
            Driving time only. Rental prices and vehicles come from the rental company.</Notice>}
          {liveMap && !!route.polyline && <View style={s.map}>
            <MapView style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined} toolbarEnabled={false}
              initialRegion={(() => {
                const pts = decodePolyline(route.polyline!);
                const lats = pts.map(p => p.latitude), lngs = pts.map(p => p.longitude);
                return { latitude: (Math.min(...lats) + Math.max(...lats)) / 2, longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
                  latitudeDelta: Math.max(0.01, (Math.max(...lats) - Math.min(...lats)) * 1.3), longitudeDelta: Math.max(0.01, (Math.max(...lngs) - Math.min(...lngs)) * 1.3) };
              })()}>
              <Polyline coordinates={decodePolyline(route.polyline)} strokeColor={green} strokeWidth={4} />
            </MapView>
          </View>}
          <Text style={s.subheading}>Steps</Text>
          {route.steps.map((st, i) => <View key={i} style={s.step}>
            <View style={s.stepIcon}><Ionicons name={modeIcon(st.mode)} size={18} color={green} /></View>
            <View style={s.flex}>
              {st.line ? <>
                <View style={s.inline}><LineBadge line={st.line} /><Text style={s.rowTitle}>{st.headsign ? 'toward ' + st.headsign : st.line.long ?? ''}</Text></View>
                <Text style={s.body}>{st.from} → {st.to}</Text>
                <Text style={s.muted}>{st.departure ? 'Departs ' + clock(Date.parse(st.departure)) : ''}{st.arrival ? ' · Arrives ' + clock(Date.parse(st.arrival)) : ''}{st.stops ? ' · ' + st.stops + (st.stops === 1 ? ' stop' : ' stops') : ''}</Text>
                {!!st.line.agency && <Text style={s.faint}>{st.line.agency}</Text>}
              </> : <Text style={s.body}>{st.mode === 'Walk' ? 'Walk' : st.mode === 'Cycle' ? 'Cycle' : 'Drive'} {formatMeters(st.meters)} · {formatSeconds(st.seconds)}</Text>}
            </View>
          </View>)}
          {route.steps.some(st => st.line) && <Text style={s.faint}>Scheduled times from {route.source}. Live departures are on each stop’s page under Nearby when the agency is connected.</Text>}
          <Button icon="open-outline" label="Open in Google Maps" onPress={() => openUrl(dest ? directionsTo(dest.point, googleTravelMode(route.mode), mode === 'me' ? undefined : origin, dest.id) :
            mapSearch('directions'))} />
          {!!route.leave && <>
            <Text style={s.label}>Remind me before leaving</Text>
            <View style={s.buttonRow}>{[5, 10, 15].map(lead => <Pressable key={lead} accessibilityRole="button" onPress={() => void remind(route, lead)} style={[s.smallButton, s.smallSecondary]}>
              <Ionicons name="alarm-outline" size={15} color={green} /><Text style={s.smallSecondaryText}>{lead} min before</Text></Pressable>)}</View>
          </>}
          <Text style={s.attribution}>Google Maps</Text>
        </ScrollView>}
      </View>
    </Modal>
  </View>;
}

function DepartureRow({ d, now, timezone, onPress }: { d: Departure; now: number; timezone?: string; onPress?: () => void }) {
  const delay = d.live ? delayText(d.delay) : '';
  return <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress} onPress={onPress} style={s.departure}>
    <LineBadge line={d.line} />
    <View style={s.flex}>
      <Text style={[s.rowTitle, d.canceled && s.strike]} numberOfLines={1}>{d.headsign ?? d.line?.long ?? ''}</Text>
      <View style={s.inline}>
        <Tag text={d.live ? 'Live' : 'Scheduled'} tone={d.live ? 'live' : 'scheduled'} />
        {d.canceled && <Tag text="Canceled" tone="bad" />}
        {!!delay && <Text style={[s.small, d.delay && d.delay >= 60 ? s.late : s.onTime]}>{delay}</Text>}
        {!!d.platform && <Text style={s.faint}>{/platform/i.test(d.platform) ? d.platform : 'Platform ' + d.platform}</Text>}
        {d.wheelchair === 'yes' && <Ionicons name="accessibility" size={13} color="#1f5fa8" accessibilityLabel="Wheelchair accessible" />}
      </View>
      {!!d.location && <Text style={s.faint} numberOfLines={1}>{d.location}</Text>}
    </View>
    <View style={s.when}>
      <Text style={[s.countdown, d.canceled && s.strike]}>{countdown(d.time, now, timezone)}</Text>
      <Text style={s.faint}>{clock(d.time, timezone)}</Text>
    </View>
    {!!onPress && <Ionicons name="chevron-forward" size={15} color="#61736c" />}
  </Pressable>;
}

const s = StyleSheet.create({
  shell: { flex: 1, backgroundColor: '#f6f6ef' }, flex: { flex: 1 }, spinner: { marginVertical: 16 }, dimmed: { opacity: 0.7 },
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 18, paddingBottom: 28, gap: 12 },
  heading: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 27, color: green, fontWeight: '700' },
  detailTitle: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 27, color: green, fontWeight: '700' },
  subheading: { fontSize: 18, color: green, fontWeight: '800', marginTop: 4 },
  label: { color: '#45633d', fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  muted: { color: '#526660', fontSize: 14, lineHeight: 20 }, faint: { color: '#6c7c76', fontSize: 12, lineHeight: 17 },
  body: { color: '#22392f', fontSize: 15, lineHeight: 21 }, error: { color: '#a33535', fontSize: 14, lineHeight: 20 },
  small: { fontSize: 12, fontWeight: '700' }, late: { color: '#b0413e' }, onTime: { color: '#1d7a46' },
  link: { color: green, fontWeight: '800', textDecorationLine: 'underline', fontSize: 14 },
  travel: { color: '#45633d', fontSize: 13, fontWeight: '700' }, strike: { textDecorationLine: 'line-through', opacity: 0.6 },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, alignItems: 'center' },
  segment: { flexDirection: 'row', backgroundColor: '#e7eee2', borderRadius: 14, padding: 3 },
  segmentItem: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 38, borderRadius: 11 },
  segmentOn: { backgroundColor: green }, segmentText: { fontSize: 12.5, fontWeight: '700', color: green }, segmentTextOn: { fontSize: 12.5, fontWeight: '700', color: '#fff' },
  viewSwitch: { flexDirection: 'row', gap: 7 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, backgroundColor: '#fff', borderRadius: 15, borderWidth: 1, borderColor: '#e7ebe3', flexWrap: 'wrap' },
  noticeBad: { borderColor: '#efcfcf', backgroundColor: '#fff8f7' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#fff', borderRadius: 16, padding: 12, borderWidth: 1, borderColor: '#e7ebe3' },
  rowIcon: { width: 44, height: 44, backgroundColor: '#ecf0e6', borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  rowTitle: { color: '#193a32', fontSize: 16, fontWeight: '800', flexShrink: 1 },
  lineBadge: { minWidth: 30, paddingHorizontal: 8, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  lineBadgeSmall: { minWidth: 22, height: 20, paddingHorizontal: 6, borderRadius: 6 },
  lineText: { fontWeight: '900', fontSize: 13 }, lineTextSmall: { fontSize: 11 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  tagLive: { backgroundColor: '#dcf1e3' }, tagScheduled: { backgroundColor: '#e3ebf6' }, tagBad: { backgroundColor: '#f8dedc' }, tagPlain: { backgroundColor: '#eef1ea' },
  tagText: { fontSize: 11, fontWeight: '800' }, tagTextLive: { color: '#14683a' }, tagTextBad: { color: '#9b3b38' }, tagTextPlain: { color: '#2b4d8a' },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#1d9a52' },
  alert: { gap: 6, padding: 13, backgroundColor: '#fff7ec', borderRadius: 15, borderWidth: 1, borderColor: '#f0dcc0' },
  alertTitle: { color: '#6b3f10', fontWeight: '800', fontSize: 14 },
  map: { height: 300, borderRadius: 18, overflow: 'hidden', backgroundColor: '#ecf0e6' },
  departure: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderRadius: 14, padding: 11, borderWidth: 1, borderColor: '#e7ebe3' },
  when: { alignItems: 'flex-end', minWidth: 62 }, countdown: { color: green, fontSize: 18, fontWeight: '900' },
  tripStop: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  tripDot: { width: 10, height: 10, borderRadius: 5 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: '#cedbd0', borderRadius: 14, paddingHorizontal: 12, minHeight: 46 },
  searchInput: { flex: 1, color: '#193a32', fontSize: 16, paddingVertical: 10 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: '#fff', borderRadius: 14, borderWidth: 1, borderColor: '#e7ebe3' },
  route: { gap: 8, backgroundColor: '#fff', borderRadius: 18, padding: 13, borderWidth: 1, borderColor: '#e7ebe3' },
  routeTop: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  duration: { color: green, fontSize: 20, fontWeight: '900' },
  walkChip: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 4 },
  step: { flexDirection: 'row', gap: 11, paddingVertical: 6, borderBottomWidth: 1, borderColor: '#e7ebe3' },
  stepIcon: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  box: { gap: 8, padding: 14, backgroundColor: '#fff', borderRadius: 17, borderWidth: 1, borderColor: '#e7ebe3' },
  offer: { gap: 4, paddingVertical: 8, borderTopWidth: 1, borderColor: '#e7ebe3' },
  card: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#e7ebe3', overflow: 'hidden' },
  cardPhoto: { height: 150, backgroundColor: '#ecf0e6' }, cardBody: { padding: 14, gap: 5 },
  cardTitle: { color: '#193a32', fontSize: 18, fontWeight: '800' },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  smallButton: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: green, borderRadius: 12, paddingHorizontal: 12, minHeight: 40 },
  smallButtonText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  smallSecondary: { backgroundColor: '#e7eee2' }, smallSecondaryText: { color: green, fontWeight: '800', fontSize: 13 },
  switch: { width: 50, height: 30, borderRadius: 15, backgroundColor: '#cfd8cf', padding: 3 }, switchOn: { backgroundColor: '#1d7a46' },
  knob: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff' }, knobOn: { marginLeft: 20 },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  attribution: { color: '#5a6965', fontSize: 12, fontWeight: '700', alignSelf: 'flex-end' },
});
