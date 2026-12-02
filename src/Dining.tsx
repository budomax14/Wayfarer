/**
 * Dining: restaurant discovery around the traveler's location, their stay, the destination or a map area.
 *
 * Data comes from Google Places (New) through the Wayfarer server, so no key is in the app. Results are kept in
 * memory for the session only. Favorites store Google place IDs only, which Google allows keeping; their details
 * are fetched again when shown. Nothing is invented: fields Google doesn't return are left out.
 */
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Linking, Modal, NativeScrollEvent, NativeSyntheticEvent, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import MapView, { Marker, PROVIDER_GOOGLE, Region } from 'react-native-maps';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiUrl, Destination, distance, examples, mapSearch, Place, Point, request } from './travel';
import { CoverImage, Gallery, LazyScrollView, PhotoCredit, PhotoViewer, useCover } from './photos';
import {
  CUISINES, Diet, DIETS, directionsUrl, distanceMiles, filterRestaurants, formatDuration, formatMiles, LocalFilters, Meal,
  MEALS, mergeRestaurants, MILE_KM, openStatus, phoneLink, priceLabel, priceSymbols, Radius, RADII, radiusForRegion,
  regionFor, Restaurant, RestaurantCursor, RestaurantPage, RestaurantSort, RESTAURANT_SORTS, sortRestaurants, todayHours,
  todayIndex, TravelTime, vegetarianFriendly,
} from './restaurants';

type Icon = keyof typeof Ionicons.glyphMap;
type OriginMode = 'me' | 'stay' | 'destination' | 'area';
type View3 = 'list' | 'map' | 'saved';
type LocationState = {
  state: 'checking' | 'asking' | 'locating' | 'ready' | 'denied' | 'off' | 'error'; point?: Point; canAsk?: boolean;
};
type SearchParams = { point: Point; radius: Radius; cuisine?: string; diet?: Diet; query?: string };
export type DiningProps = {
  /** False while another tab is showing; the screen stays mounted so results survive tab switches. */
  active: boolean;
  city: Destination; stay?: Place;
  /** Opens the stay picker (hotel, Airbnb or address). */
  onSetStay: () => void;
  /** Whether an embedded Google map may show live Places content on this device and build. */
  liveMap: boolean; googleProvider: boolean;
  tripTitle: string; dayPicker: ReactNode; day: number;
  onAddToTrip: (place: Place) => void;
  onOpenSample: (place: Place) => void;
};

const green = '#123b34';
const FAVORITES_KEY = 'wayfarer-favorite-restaurants-v1';
const PAGE = 20;
const MAX_MARKERS = 300;

function openUrl(url?: string) {
  if (!url || !/^(https:\/\/|tel:)/i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
}
const toPoint = (l: Location.LocationObject): Point => ({ latitude: l.coords.latitude, longitude: l.coords.longitude });
const domain = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/.*$/, '');

// ---- Small building blocks ----
function Stars({ rating, size = 14 }: { rating: number; size?: number }) {
  return <View style={s.stars} accessible accessibilityLabel={rating.toFixed(1) + ' out of 5 stars'}>
    {[1, 2, 3, 4, 5].map(i => <Ionicons key={i} size={size} color="#e0a526"
      name={rating >= i - 0.25 ? 'star' : rating >= i - 0.75 ? 'star-half' : 'star-outline'} />)}
  </View>;
}
function RatingLine({ r, large = false }: { r: Restaurant; large?: boolean }) {
  if (r.rating === undefined) return <Text style={s.muted}>No Google ratings yet</Text>;
  return <View style={s.inline}>
    <Text style={[s.ratingValue, large && s.ratingLarge]}>{r.rating.toFixed(1)}</Text>
    <Stars rating={r.rating} size={large ? 17 : 13} />
    {!!r.reviews && <Text style={s.muted}>({r.reviews.toLocaleString()}{large ? r.reviews === 1 ? ' Google review' : ' Google reviews' : ''})</Text>}
  </View>;
}
function StatusLine({ r, hours = true }: { r: Restaurant; hours?: boolean }) {
  const status = openStatus(r);
  const today = hours ? todayHours(r) : undefined;
  return <Text style={s.small} numberOfLines={2}>
    <Text style={status.tone === 'open' ? s.open : status.tone === 'closed' ? s.closed : s.muted}>{status.text}</Text>
    {!!today && <Text style={s.muted}>{'  ·  Today ' + today}</Text>}
  </Text>;
}
function TravelLine({ r, origin, originLabel, time, routesOff }: {
  r: Restaurant; origin: Point; originLabel: string; time?: TravelTime; routesOff: boolean;
}) {
  const miles = distanceMiles(origin, r.point);
  return <View style={s.inline}>
    <Ionicons name="navigate-outline" size={13} color="#45633d" />
    <Text style={s.travel}>{formatMiles(miles)} from {originLabel}</Text>
    {time?.drive !== undefined && <><Ionicons name="car-outline" size={14} color="#45633d" /><Text style={s.travel}>{formatDuration(time.drive)}</Text></>}
    {time?.walk !== undefined && <><Ionicons name="walk-outline" size={14} color="#45633d" /><Text style={s.travel}>{formatDuration(time.walk)}</Text></>}
    {!time && !routesOff && !!apiUrl && <Text style={s.faint}>· times loading</Text>}
  </View>;
}
function Services({ r }: { r: Restaurant }) {
  const items: [boolean | undefined, string][] = [[r.dineIn, 'Dine-in'], [r.takeout, 'Takeout'], [r.delivery, 'Delivery']];
  const known = items.filter(([value]) => value !== undefined);
  if (!known.length) return null;
  return <View style={s.badges}>{known.map(([value, label]) =>
    <View key={label} style={[s.badge, !value && s.badgeOff]} accessible accessibilityLabel={(value ? '' : 'No ') + label}>
      <Ionicons name={value ? 'checkmark' : 'close'} size={12} color={value ? green : '#8a6a6a'} />
      <Text style={value ? s.badgeText : s.badgeTextOff}>{label}</Text>
    </View>)}</View>;
}
function Chip({ label, on = false, onPress, icon }: { label: string; on?: boolean; onPress: () => void; icon?: Icon }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} onPress={onPress} style={[s.chip, on && s.chipOn]}>
    {!!icon && <Ionicons name={icon} size={14} color={on ? '#fff' : green} />}
    <Text style={on ? s.chipTextOn : s.chipText}>{label}</Text>
  </Pressable>;
}
function ChipRow({ children }: { children: ReactNode }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    contentContainerStyle={s.chipRow} style={s.chipScroll}>{children}</ScrollView>;
}
function Button({ label, onPress, secondary = false, icon, disabled = false }: {
  label: string; onPress: () => void; secondary?: boolean; icon?: Icon; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={[s.button, secondary && s.buttonSecondary, disabled && s.dim]}>
    {!!icon && <Ionicons name={icon} size={17} color={secondary ? green : '#fff'} />}
    <Text style={secondary ? s.buttonTextSecondary : s.buttonText}>{label}</Text>
  </Pressable>;
}
function IconAction({ icon, label, onPress, disabled = false, on = false }: {
  icon: Icon; label: string; onPress: () => void; disabled?: boolean; on?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={[s.iconAction, disabled && s.dim]}>
    <View style={[s.iconCircle, on && s.iconCircleOn]}><Ionicons name={icon} size={21} color={on ? '#fff' : green} /></View>
    <Text style={s.iconLabel} numberOfLines={1}>{label}</Text>
  </Pressable>;
}
function FavoriteButton({ on, onPress, title }: { on: boolean; onPress: () => void; title: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={(on ? 'Remove ' : 'Save ') + title + (on ? ' from favorites' : ' to favorites')}
    hitSlop={8} onPress={onPress} style={s.heart}>
    <Ionicons name={on ? 'heart' : 'heart-outline'} size={20} color={on ? '#d0483e' : green} />
  </Pressable>;
}

// ---- Restaurant card ----
type CardProps = {
  r: Restaurant; origin: Point; originLabel: string; time?: TravelTime; routesOff: boolean;
  requestTime: (r: Restaurant) => void; favorite: boolean; onFavorite: () => void; onPress: () => void;
};
function RestaurantCard({ r, origin, originLabel, time, routesOff, requestTime, favorite, onFavorite, onPress }: CardProps) {
  const cover = useCover(r);
  useEffect(() => { if (cover.seen) requestTime(r); }, [cover.seen, r.id, requestTime]);
  const status = openStatus(r);
  const price = priceLabel(r);
  const call = phoneLink(r);
  return <Pressable accessibilityRole="button" accessibilityLabel={r.title + ', ' + status.text} onPress={onPress} style={s.card}>
    <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={s.cardPhoto}>
      <CoverImage {...cover} width={800} icon="restaurant-outline" label={'Photo of ' + r.title} />
      <View style={[s.statusPill, status.tone === 'open' ? s.pillOpen : status.tone === 'closed' ? s.pillClosed : s.pillUnknown]}>
        <Text style={s.pillText}>{status.tone === 'open' ? 'Open' : status.tone === 'closed' ? 'Closed' : 'Hours unknown'}</Text>
      </View>
      <View style={s.heartWrap}><FavoriteButton on={favorite} onPress={onFavorite} title={r.title} /></View>
    </View>
    <View style={s.cardBody}>
      <PhotoCredit photo={cover.photo} />
      <Text style={s.cardTitle} numberOfLines={2}>{r.title}</Text>
      <RatingLine r={r} />
      {(!!r.cuisine || !!price) && <Text style={s.meta} numberOfLines={1}>{[r.cuisine, price].filter(Boolean).join('  ·  ')}</Text>}
      <StatusLine r={r} />
      <TravelLine r={r} origin={origin} originLabel={originLabel} time={time} routesOff={routesOff} />
      {!!r.address && <Text style={s.muted} numberOfLines={2}>{r.address}</Text>}
      <Services r={r} />
      {(!!call || !!r.website) && <View style={s.contactRow}>
        {!!call && <Pressable accessibilityRole="link" accessibilityLabel={'Call ' + r.title} onPress={() => openUrl(call)} style={s.contact} hitSlop={6}>
          <Ionicons name="call-outline" size={14} color={green} /><Text style={s.contactText}>{r.phone ?? r.intlPhone}</Text>
        </Pressable>}
        {!!r.website && <Pressable accessibilityRole="link" accessibilityLabel={'Website of ' + r.title} onPress={() => openUrl(r.website)} style={[s.contact, s.flexShrink]} hitSlop={6}>
          <Ionicons name="globe-outline" size={14} color={green} /><Text style={s.contactText} numberOfLines={1}>{domain(r.website)}</Text>
        </Pressable>}
      </View>}
    </View>
  </Pressable>;
}
/** The small card shown over the map when a marker is selected. */
function PreviewCard({ r, origin, originLabel, time, routesOff, requestTime, favorite, onFavorite, onPress, onClose }: CardProps & { onClose: () => void }) {
  const cover = useCover(r);
  useEffect(() => { requestTime(r); }, [r.id, requestTime]);
  return <Pressable accessibilityRole="button" accessibilityLabel={'Open ' + r.title} onPress={onPress} style={s.preview}>
    <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={s.previewPhoto}>
      <CoverImage {...cover} icon="restaurant-outline" label={'Photo of ' + r.title} />
    </View>
    <View style={s.flex}>
      <Text style={s.previewTitle} numberOfLines={1}>{r.title}</Text>
      <RatingLine r={r} />
      <Text style={s.meta} numberOfLines={1}>{[r.cuisine, priceLabel(r)].filter(Boolean).join('  ·  ')}</Text>
      <StatusLine r={r} hours={false} />
      <TravelLine r={r} origin={origin} originLabel={originLabel} time={time} routesOff={routesOff} />
      <PhotoCredit photo={cover.photo} />
    </View>
    <View style={s.previewSide}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close preview" onPress={onClose} hitSlop={8}>
        <Ionicons name="close" size={20} color="#61736c" />
      </Pressable>
      <FavoriteButton on={favorite} onPress={onFavorite} title={r.title} />
    </View>
  </Pressable>;
}

// ---- The Dining screen ----
export function Dining(props: DiningProps) {
  const { active, city, stay, onSetStay, liveMap, googleProvider } = props;
  const insets = useSafeAreaInsets();
  const [loc, setLoc] = useState<LocationState>({ state: 'checking' });
  const [mode, setMode] = useState<OriginMode>('me');
  const [area, setArea] = useState<Point>();
  const [radius, setRadius] = useState<Radius>(5);
  const [cuisine, setCuisine] = useState<string>();
  const [diet, setDiet] = useState<Diet>();
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<RestaurantSort>('Nearest');
  const [filters, setFilters] = useState<LocalFilters>({ openNow: false, prices: [] });
  const [view, setView] = useState<View3>('list');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [results, setResults] = useState<Restaurant[]>([]);
  const [next, setNext] = useState<RestaurantCursor | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(PAGE);
  const [selected, setSelected] = useState<Restaurant>();
  const [detail, setDetail] = useState<'loading' | 'ready' | 'error'>();
  const [viewer, setViewer] = useState<number>();
  const [preview, setPreview] = useState<Restaurant>();
  const [favorites, setFavorites] = useState<string[]>([]);
  const [known, setKnown] = useState<Record<string, Restaurant>>({});
  const [favMissing, setFavMissing] = useState<string[]>([]);
  const [times, setTimes] = useState<Record<string, TravelTime>>({});
  const [routesOff, setRoutesOff] = useState(false);
  const [mapMoved, setMapMoved] = useState(false);
  const [started, setStarted] = useState(false);

  const origin: Point | undefined = mode === 'me' ? loc.point : mode === 'stay' ? stay?.point : mode === 'area' ? area : city.point;
  const originKey = origin ? origin.latitude.toFixed(4) + ',' + origin.longitude.toFixed(4) : '';
  const originLabel = mode === 'me' ? 'you' : mode === 'stay' ? 'your stay' : mode === 'area' ? 'map center' : 'center of ' + city.title;
  const place = mode === 'me' ? 'near you' : mode === 'stay' ? 'near ' + (stay?.title ?? 'your stay') : mode === 'area' ? 'in this map area' : 'in ' + city.title;

  // ---- Location ----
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
      const last = await Location.getLastKnownPositionAsync({ maxAge: 5 * 60000, requiredAccuracy: 500 });
      if (last) setLoc({ state: 'ready', point: toPoint(last) });
      const fresh = toPoint(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
      // Keep the quick position when the precise one is close by, so the search doesn't run twice.
      setLoc(old => old.point && distance(old.point, fresh) < 0.2 ? { state: 'ready', point: old.point } : { state: 'ready', point: fresh });
      return true;
    } catch {
      setLoc(old => ({ state: old.point ? 'ready' : 'error', point: old.point }));
      return Boolean(loc.point);
    }
  }, [loc.point]);
  // Ask for location the first time the traveler opens Dining; without it, search around the destination.
  useEffect(() => {
    if (!active || started) return;
    setStarted(true);
    void locate(true).then(ok => { if (!ok) setMode(m => m === 'me' ? 'destination' : m); });
  }, [active, started, locate]);
  function chooseMyLocation() {
    if (loc.state === 'denied' && !loc.canAsk) {
      Alert.alert('Location is off for Wayfarer', 'Allow location access in Settings to find restaurants near you.', [
        { text: 'Not now', style: 'cancel' }, { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    if (loc.point) { setMode('me'); void locate(false); return; }
    setMode('me');
    void locate(true).then(ok => { if (!ok) setMode('destination'); });
  }
  function chooseStayOrigin() {
    setMode('stay');
    if (!stay) pickStay();
  }
  /** iOS can't show the stay picker over another sheet, so the filter sheet closes first. */
  function pickStay() {
    if (!filtersOpen) { onSetStay(); return; }
    setFiltersOpen(false);
    setTimeout(onSetStay, 450);
  }

  // ---- Favorites (place IDs only) ----
  useEffect(() => {
    AsyncStorage.getItem(FAVORITES_KEY).then(raw => {
      const stored = raw ? JSON.parse(raw) : [];
      if (Array.isArray(stored)) setFavorites(stored.filter((id): id is string => typeof id === 'string').slice(0, 500));
    }).catch(() => { /* Favorites stay empty; saving tries again. */ });
  }, []);
  function toggleFavorite(r: Restaurant) {
    setKnown(old => ({ ...old, [r.id]: { ...old[r.id], ...r } }));
    updateFavorites(old => old.includes(r.id) ? old.filter(id => id !== r.id) : [r.id, ...old]);
  }
  const removeFavorite = (id: string) => updateFavorites(old => old.filter(item => item !== id));
  function updateFavorites(change: (old: string[]) => string[]) {
    setFavorites(old => {
      const nextList = change(old);
      AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(nextList))
        .catch(() => Alert.alert('Favorites not saved', 'Your favorites could not be saved on this device.'));
      return nextList;
    });
  }
  useEffect(() => {
    if (!active || view !== 'saved' || !apiUrl) return;
    const wanted = favorites.filter(id => !known[id] && !favMissing.includes(id)).slice(0, 8);
    if (!wanted.length) return;
    let live = true;
    void Promise.allSettled(wanted.map(id => request<Restaurant>('/restaurant/' + encodeURIComponent(id) + '?brief=1'))).then(list => {
      if (!live) return;
      const loaded: Record<string, Restaurant> = {};
      const failed: string[] = [];
      list.forEach((result, i) => result.status === 'fulfilled' ? loaded[wanted[i]] = result.value : failed.push(wanted[i]));
      setKnown(old => ({ ...old, ...loaded }));
      if (failed.length) setFavMissing(old => [...old, ...failed]);
    });
    return () => { live = false; };
  }, [active, view, favorites, known, favMissing]);

  // ---- Search with progressive loading ----
  useEffect(() => {
    const value = queryInput.trim();
    const timer = setTimeout(() => setQuery(value.length >= 2 ? value : ''), 600);
    return () => clearTimeout(timer);
  }, [queryInput]);
  const run = useRef(0);
  const busy = useRef(false);
  const nextRef = useRef<RestaurantCursor | null>(null);
  const params = useRef<SearchParams>(undefined);
  const ids = useRef(new Set<string>());
  // Pages fetched automatically to fill the screen; scrolling or "Load more" adds to it, so cost stays bounded.
  const budget = useRef(0);
  useEffect(() => {
    if (!apiUrl || !origin || !started) return;
    run.current++;
    busy.current = false;
    ids.current = new Set();
    params.current = { point: origin, radius, cuisine, diet, query: query || undefined };
    nextRef.current = { task: 0 };
    budget.current = 4;
    setResults([]); setNext({ task: 0 }); setProgress(undefined); setError(''); setLoadingMore(false);
    setVisible(PAGE); setPreview(undefined);
  }, [originKey, radius, cuisine, diet, query, started]);

  async function loadMore() {
    if (busy.current || !nextRef.current || !params.current) return;
    const id = run.current;
    busy.current = true;
    setLoadingMore(true); setError('');
    let cursor: RestaurantCursor | null = nextRef.current;
    try {
      // Skip searches that only return places already shown (up to 4 requests), so each load adds something.
      for (let tries = 0; cursor && tries < 4; tries++) {
        const page: RestaurantPage = await request<RestaurantPage>('/restaurants', { ...params.current, cursor });
        if (id !== run.current) return;
        const fresh = page.places.filter(p => !ids.current.has(p.id));
        fresh.forEach(p => ids.current.add(p.id));
        setResults(old => mergeRestaurants(old, page.places));
        cursor = page.next;
        setProgress({ done: page.done, total: page.total });
        if (fresh.length) break;
      }
      nextRef.current = cursor; setNext(cursor);
    } catch (e) {
      if (id === run.current) setError((e as Error).message);
    } finally {
      if (id === run.current) { busy.current = false; setLoadingMore(false); }
    }
  }

  const filtered = useMemo(() => origin ? filterRestaurants(results, filters, origin, radius) : [], [results, filters, origin, radius]);
  const sorted = useMemo(() => origin ? sortRestaurants(filtered, sort, origin) : [], [filtered, sort, origin]);
  // Keep loading until there's a screenful of matches, within the automatic budget.
  useEffect(() => {
    if (!active || loadingMore || !next || error || view === 'saved' || budget.current <= 0) return;
    if (filtered.length >= visible) return;
    budget.current--;
    void loadMore();
  }, [active, loadingMore, next, error, view, filtered.length, visible]);
  function more() {
    budget.current = Math.max(budget.current, 2);
    setVisible(v => v + PAGE);
    if (filtered.length <= visible) void loadMore();
  }
  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    if (view === 'list' && layoutMeasurement.height + contentOffset.y >= contentSize.height - 700 && !loadingMore &&
        (visible < filtered.length || next)) {
      if (visible >= filtered.length) budget.current = Math.max(budget.current, 2);
      setVisible(v => v + PAGE);
    }
  }

  // ---- Travel times, requested in batches for cards that are on screen ----
  const queue = useRef(new Map<string, Point>());
  const asked = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timeOrigin = useRef<{ key: string; point?: Point }>({ key: '' });
  const routesOffRef = useRef(false);
  useEffect(() => {
    timeOrigin.current = { key: originKey, point: origin };
    queue.current.clear(); asked.current.clear(); setTimes({});
  }, [originKey]);
  const flush = () => {
    timer.current = undefined;
    const { key, point } = timeOrigin.current;
    if (!point || !queue.current.size) return;
    const batch = [...queue.current].slice(0, 25);
    batch.forEach(([id]) => queue.current.delete(id));
    if (queue.current.size) timer.current = setTimeout(flush, 300);
    request<{ available: boolean; times: Record<string, TravelTime> }>('/routes', {
      origin: point, places: batch.map(([id, p]) => ({ id, point: p })),
    }).then(result => {
      if (key !== timeOrigin.current.key) return;
      if (!result.available) { routesOffRef.current = true; setRoutesOff(true); return; }
      // Places with no route get an empty entry so they stop showing "loading".
      setTimes(old => ({ ...old, ...Object.fromEntries(batch.map(([id]) => [id, result.times[id] ?? {}])) }));
    }).catch(() => {
      if (key === timeOrigin.current.key) setTimes(old => ({ ...old, ...Object.fromEntries(batch.map(([id]) => [id, {}])) }));
    });
  };
  const requestTime = useCallback((r: Restaurant) => {
    if (!apiUrl || routesOffRef.current || !timeOrigin.current.point || asked.current.has(r.id)) return;
    asked.current.add(r.id);
    queue.current.set(r.id, r.point);
    if (!timer.current) timer.current = setTimeout(flush, 300);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // ---- Details ----
  const detailRun = useRef('');
  function openDetails(r: Restaurant) {
    setSelected(r); setViewer(undefined); setDetail('loading');
    requestTime(r);
    detailRun.current = r.id;
    request<Restaurant>('/restaurant/' + encodeURIComponent(r.id)).then(full => {
      if (detailRun.current !== r.id) return;
      setSelected(current => current?.id === full.id ? { ...current, ...full } : current);
      setKnown(old => ({ ...old, [full.id]: full }));
      setDetail('ready');
    }).catch(() => { if (detailRun.current === r.id) setDetail('error'); });
  }
  function closeDetails() { detailRun.current = ''; setSelected(undefined); setViewer(undefined); }
  function reserve(r: Restaurant) {
    const call = phoneLink(r);
    const buttons: { text: string; onPress?: () => void; style?: 'cancel' }[] = [];
    if (call) buttons.push({ text: 'Call to reserve', onPress: () => openUrl(call) });
    else if (r.website) buttons.push({ text: 'Restaurant website', onPress: () => openUrl(r.website) });
    buttons.push({ text: 'Google Maps', onPress: () => openUrl(r.links?.place ?? r.map ?? mapSearch(r.title + ', ' + (r.address ?? ''))) });
    buttons.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Reserve a table', 'Google lists ' + r.title + ' as taking reservations. Book with the restaurant directly, ' +
      'or with a booking partner when Google Maps shows one.', buttons);
  }

  // ---- Map ----
  const mapRef = useRef<MapView>(null);
  const region = useRef<Region | undefined>(undefined);
  useEffect(() => {
    if (origin && mapRef.current) mapRef.current.animateToRegion(regionFor(origin, radius), 350);
    setMapMoved(false);
  }, [originKey, radius]);
  function onRegionChange(next: Region) {
    region.current = next;
    if (!origin) return;
    const expected = regionFor(origin, radius).latitudeDelta;
    const moved = distance(origin, next) > Math.max(0.3, radius * MILE_KM * 0.15) ||
      next.latitudeDelta > expected * 1.8 || next.latitudeDelta < expected / 2.5;
    setMapMoved(moved);
  }
  function searchArea() {
    const r = region.current;
    if (!r) return;
    setArea({ latitude: r.latitude, longitude: r.longitude });
    setRadius(radiusForRegion(r.latitudeDelta));
    setMode('area'); setMapMoved(false); setPreview(undefined);
  }

  const activeFilters = (filters.openNow ? 1 : 0) + filters.prices.length + (filters.meal ? 1 : 0) + (diet ? 1 : 0) + (cuisine ? 1 : 0) + (query ? 1 : 0);
  function clearFilters() {
    setFilters({ openNow: false, prices: [] }); setDiet(undefined); setCuisine(undefined); setQueryInput(''); setQuery('');
  }
  const togglePrice = (level: number) => setFilters(f => ({ ...f, prices: f.prices.includes(level) ? f.prices.filter(p => p !== level) : [...f.prices, level] }));
  const setMeal = (meal: Meal) => setFilters(f => ({ ...f, meal: f.meal === meal ? undefined : meal }));

  // ---- Pieces of the screen ----
  const cardProps = (r: Restaurant): CardProps => ({
    r, origin: origin!, originLabel, time: times[r.id], routesOff: routesOff || !origin, requestTime, favorite: favorites.includes(r.id),
    onFavorite: () => toggleFavorite(r), onPress: () => openDetails(r),
  });
  const viewSwitch = <View style={s.segment} accessibilityRole="tablist">
    {([['list', 'List', 'list-outline'], ['map', 'Map', 'map-outline'], ['saved', 'Saved', 'heart-outline']] as [View3, string, Icon][]).map(([value, label, icon]) =>
      <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: view === value }}
        onPress={() => { setView(value); setPreview(undefined); }} style={[s.segmentItem, view === value && s.segmentOn]}>
        <Ionicons name={icon} size={15} color={view === value ? '#fff' : green} />
        <Text style={view === value ? s.chipTextOn : s.chipText}>{label}{value === 'saved' && favorites.length ? ' ' + favorites.length : ''}</Text>
      </Pressable>)}
  </View>;
  const originControls = <>
    <ChipRow>
      <Chip icon="locate-outline" label="Near me" on={mode === 'me'} onPress={chooseMyLocation} />
      <Chip icon="bed-outline" label={stay ? 'My stay' : 'Hotel or Airbnb'} on={mode === 'stay'} onPress={chooseStayOrigin} />
      <Chip icon="location-outline" label={city.title} on={mode === 'destination'} onPress={() => setMode('destination')} />
      {!!area && <Chip icon="scan-outline" label="Map area" on={mode === 'area'} onPress={() => setMode('area')} />}
      {mode === 'stay' && !!stay && <Chip icon="swap-horizontal-outline" label="Change stay" onPress={pickStay} />}
    </ChipRow>
    <ChipRow>
      {RADII.map(value => <Chip key={value} label={value + ' mi'} on={radius === value} onPress={() => setRadius(value)} />)}
    </ChipRow>
  </>;
  const filterControls = <>
    <View style={s.search}>
      <Ionicons name="search" size={18} color="#61736c" />
      <TextInput value={queryInput} onChangeText={setQueryInput} placeholder="Search a cuisine, dish or restaurant"
        placeholderTextColor="#64736e" style={s.searchInput} autoCorrect={false} maxLength={80} returnKeyType="search"
        accessibilityLabel="Search restaurants" onSubmitEditing={() => setQuery(queryInput.trim())} />
      {!!queryInput && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8}
        onPress={() => { setQueryInput(''); setQuery(''); }}><Ionicons name="close-circle" size={18} color="#61736c" /></Pressable>}
    </View>
    <Text style={s.label}>Sort</Text>
    <ChipRow>{RESTAURANT_SORTS.map(value => <Chip key={value} label={value === 'Nearest' ? 'Nearest to ' + (mode === 'me' ? 'me' : originLabel) : value}
      icon={value === 'Nearest' ? 'navigate-outline' : value === 'Highest rated' ? 'star-outline' : 'chatbubbles-outline'}
      on={sort === value} onPress={() => setSort(value)} />)}</ChipRow>
    <Text style={s.label}>Filters</Text>
    <ChipRow>
      <Chip icon="time-outline" label="Open now" on={filters.openNow} onPress={() => setFilters(f => ({ ...f, openNow: !f.openNow }))} />
      {[1, 2, 3, 4].map(level => <Chip key={level} label={priceSymbols(level)} on={filters.prices.includes(level)} onPress={() => togglePrice(level)} />)}
      {MEALS.map(([value, label]) => <Chip key={value} label={label} on={filters.meal === value} onPress={() => setMeal(value)} />)}
      {DIETS.map(([value, label]) => <Chip key={value} icon="leaf-outline" label={label} on={diet === value} onPress={() => setDiet(diet === value ? undefined : value)} />)}
    </ChipRow>
    <Text style={s.label}>Cuisine</Text>
    <ChipRow>
      <Chip label="All" on={!cuisine} onPress={() => setCuisine(undefined)} />
      {CUISINES.map(([value, label]) => <Chip key={value} label={label} on={cuisine === value} onPress={() => setCuisine(cuisine === value ? undefined : value)} />)}
    </ChipRow>
    {(!!filters.meal || filters.prices.length > 0 || filters.openNow) &&
      <Text style={s.faint}>Open now, price and meal filters only include places where Google lists that information.</Text>}
    {!!activeFilters && <Pressable accessibilityRole="button" onPress={clearFilters} style={s.clear}><Text style={s.link}>Clear filters</Text></Pressable>}
  </>;
  const locationNotice = mode === 'me' && !loc.point && ['checking', 'asking', 'locating'].includes(loc.state) ?
    <View style={s.notice}><ActivityIndicator color={green} /><Text style={s.muted}>Finding your location…</Text></View> :
    mode !== 'me' && (loc.state === 'denied' || loc.state === 'off' || loc.state === 'error') && !loc.point ?
      <View style={s.notice}>
        <Ionicons name="location-outline" size={18} color={green} />
        <Text style={[s.muted, s.flex]}>{loc.state === 'off' ? 'Location Services are off.' : loc.state === 'error' ? 'Your location is unavailable.' :
          'Location access is off.'} Showing restaurants {place}.</Text>
        <Pressable accessibilityRole="button" onPress={chooseMyLocation} hitSlop={6}><Text style={s.link}>Use my location</Text></Pressable>
      </View> : null;
  const stayNotice = mode === 'stay' && !stay ? <View style={s.notice}>
    <Ionicons name="bed-outline" size={18} color={green} />
    <Text style={[s.muted, s.flex]}>Choose your hotel, Airbnb or any address to search around it.</Text>
    <Pressable accessibilityRole="button" onPress={pickStay} hitSlop={6}><Text style={s.link}>Choose stay</Text></Pressable>
  </View> : null;
  const loadingFirst = loadingMore && !results.length;
  const status = origin && !loadingFirst ? <>
    {!!error && <View style={s.notice}><Ionicons name="alert-circle-outline" size={18} color="#a33535" />
      <Text style={[s.error, s.flex]}>{error}</Text>
      <Pressable accessibilityRole="button" onPress={() => { budget.current = Math.max(budget.current, 1); void loadMore(); }} hitSlop={6}><Text style={s.link}>Retry</Text></Pressable></View>}
    {!error && !next && !results.length && <Text style={s.muted}>No restaurants found within {radius} mi {place}. Try a larger radius or another search.</Text>}
    {!!results.length && !filtered.length && <Text style={s.muted}>None of the {results.length} places loaded so far match these filters{next ? '. Load more to keep looking.' : '.'}</Text>}
  </> : null;
  const countLine = origin && (results.length > 0 || loadingFirst) ? <Text style={s.count}>
    {loadingFirst ? 'Searching…' : filtered.length.toLocaleString() + (filtered.length === 1 ? ' place' : ' places') +
      (filtered.length !== results.length ? ' match · ' + results.length.toLocaleString() + ' loaded' : '')}
    {progress && next ? '  ·  searched ' + progress.done + ' of ' + progress.total + ' areas & categories' : ''}
  </Text> : null;
  const footer = origin && results.length > 0 ? <View style={s.footer}>
    {loadingMore && <ActivityIndicator color={green} />}
    {!loadingMore && (visible < filtered.length || !!next) && <Button secondary icon="add" label="Load more restaurants" onPress={more} />}
    {!next && !loadingMore && <Text style={s.faint}>That’s every place Google lists for this search within {radius} mi {place}.</Text>}
  </View> : null;

  if (!apiUrl) {
    const samples = examples(city.id, 'Food');
    return <LazyScrollView style={s.flex} contentContainerStyle={s.content}>
      <Text style={s.heading}>Restaurants</Text>
      <View style={s.notice}>
        <Ionicons name="cloud-offline-outline" size={18} color={green} />
        <Text style={[s.muted, s.flex]}>Restaurant discovery uses live Google Places data. Connect the Places service to search near you, your stay or any city.</Text>
      </View>
      {!!samples.length && <Text style={s.subheading}>Sample places in {city.title}</Text>}
      {samples.map(p => <Pressable key={p.id} accessibilityRole="button" onPress={() => props.onOpenSample(p)} style={s.sampleRow}>
        <Ionicons name="restaurant-outline" size={20} color={green} />
        <View style={s.flex}><Text style={s.cardTitle}>{p.title}</Text><Text style={s.muted}>Sample place{p.address ? ' · ' + p.address : ''}</Text></View>
        <Ionicons name="chevron-forward" size={17} color="#61736c" />
      </Pressable>)}
    </LazyScrollView>;
  }

  const saved = favorites.map(id => known[id] ? known[id] : id);
  const savedList = <>
    <Text style={s.heading}>Saved restaurants</Text>
    {!favorites.length && <View style={s.notice}><Ionicons name="heart-outline" size={18} color={green} />
      <Text style={[s.muted, s.flex]}>Tap the heart on any restaurant to save it here.</Text></View>}
    {saved.map(item => typeof item === 'string' ?
      <View key={item} style={s.notice}>
        {favMissing.includes(item) ? <><Text style={[s.muted, s.flex]}>This place’s details are unavailable.</Text>
          <Pressable accessibilityRole="button" onPress={() => setFavMissing(old => old.filter(id => id !== item))}><Text style={s.link}>Retry</Text></Pressable>
          <Pressable accessibilityRole="button" onPress={() => removeFavorite(item)}><Text style={s.link}>Remove</Text></Pressable></> :
          <><ActivityIndicator color={green} /><Text style={s.muted}>Loading saved place…</Text></>}
      </View> :
      <RestaurantCard key={item.id} {...cardProps(item)} origin={origin ?? city.point} originLabel={origin ? originLabel : 'center of ' + city.title} />)}
    {!!favorites.length && <Text style={s.faint}>Favorites are saved on this device by Google place ID. Details are loaded fresh from Google.</Text>}
  </>;

  const mapUsable = liveMap && !!origin;
  const mapView = <View style={s.flex}>
    <View style={[s.mapBar, { paddingHorizontal: 14 }]}>
      {viewSwitch}
      <Pressable accessibilityRole="button" onPress={() => setFiltersOpen(true)} style={[s.chip, activeFilters > 0 && s.chipOn]}>
        <Ionicons name="options-outline" size={15} color={activeFilters ? '#fff' : green} />
        <Text style={activeFilters ? s.chipTextOn : s.chipText}>Filters{activeFilters ? ' · ' + activeFilters : ''}</Text>
      </Pressable>
    </View>
    <View style={s.mapTitleRow}><Text style={s.mapTitle} numberOfLines={1}>Restaurants {place} · {radius} mi</Text></View>
    {locationNotice && <View style={s.pad}>{locationNotice}</View>}
    {stayNotice && <View style={s.pad}>{stayNotice}</View>}
    {mapUsable ? <View style={s.flex}>
      <MapView ref={mapRef} style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined}
        initialRegion={regionFor(origin!, radius)} showsUserLocation={loc.state === 'ready'} showsMyLocationButton={false}
        onRegionChangeComplete={onRegionChange} toolbarEnabled={false}
        onPress={event => { if (event.nativeEvent.action !== 'marker-press') setPreview(undefined); }}
        accessibilityLabel={'Map of restaurants ' + place}>
        {sorted.slice(0, MAX_MARKERS).map(r => <Marker key={r.id + (preview?.id === r.id ? '-on' : '')} coordinate={r.point} title={r.title}
          pinColor={preview?.id === r.id ? '#ce7b40' : '#1f6b55'} onPress={() => setPreview(r)} />)}
        {mode !== 'me' && <Marker coordinate={origin!} title={mode === 'stay' ? stay?.title ?? 'Your stay' : mode === 'area' ? 'Search center' : city.title}
          pinColor="#4a5ccf" />}
      </MapView>
      {mapMoved && <Pressable accessibilityRole="button" onPress={searchArea} style={s.searchArea}>
        <Ionicons name="refresh" size={16} color={green} /><Text style={s.chipText}>Search this area</Text>
      </Pressable>}
      {(loadingMore || !!countLine) && !preview && <View style={s.mapStatus}>
        {loadingMore && <ActivityIndicator color={green} size="small" />}
        <Text style={s.mapStatusText} numberOfLines={1}>{loadingFirst ? 'Searching…' : filtered.length + ' on map' + (filtered.length > MAX_MARKERS ? ' (nearest ' + MAX_MARKERS + ' shown)' : '')}</Text>
        {!!next && !loadingMore && <Pressable accessibilityRole="button" onPress={more} hitSlop={6}><Text style={s.link}>Load more</Text></Pressable>}
      </View>}
      {!!error && !preview && <View style={[s.mapStatus, { top: 52 }]}><Text style={[s.error, s.flexShrink]} numberOfLines={2}>{error}</Text></View>}
      {preview && <View style={[s.previewWrap, { paddingBottom: 12 }]}>
        <PreviewCard {...cardProps(preview)} onClose={() => setPreview(undefined)} />
      </View>}
      <Text style={s.mapAttribution}>Google Maps</Text>
    </View> : <View style={[s.content, s.flex]}>
      {!!origin && <View style={s.notice}>
        <Ionicons name="map-outline" size={18} color={green} />
        <Text style={[s.muted, s.flex]}>{Platform.OS === 'ios' ? 'The in-app restaurant map needs the Google Maps SDK for iOS in this build.' :
          'The in-app map needs a Maps SDK for Android key in this build.'} You can open these results in Google Maps.</Text>
      </View>}
      {!!origin && <Button icon="open-outline" label="Open restaurants in Google Maps"
        onPress={() => openUrl(mapSearch((query || (cuisine ? CUISINES.find(([k]) => k === cuisine)?.[1] + ' ' : '') + 'restaurants') +
          ' near ' + origin.latitude.toFixed(5) + ',' + origin.longitude.toFixed(5)))} />}
    </View>}
  </View>;

  const header = <>
    {viewSwitch}
    <Text style={s.heading}>Restaurants {place}</Text>
    {originControls}
    {locationNotice}
    {stayNotice}
  </>;

  return <View style={s.flex}>
    {view === 'map' ? mapView :
      <LazyScrollView style={s.flex} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" onScroll={onScroll}>
        {view === 'saved' ? <>{viewSwitch}{savedList}</> : <>
          {header}
          {filterControls}
          {countLine}
          {loadingFirst && <ActivityIndicator color={green} style={s.spinner} />}
          {status}
          {sorted.slice(0, visible).map(r => <RestaurantCard key={r.id} {...cardProps(r)} />)}
          {footer}
        </>}
        <Text style={s.attribution}>Google Maps</Text>
      </LazyScrollView>}

    <Modal visible={filtersOpen} animationType="slide" onRequestClose={() => setFiltersOpen(false)}>
      <View style={[s.shell, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
          <View style={s.modalHeader}><Text style={s.heading}>Search & filters</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close filters" onPress={() => setFiltersOpen(false)} style={s.close}>
              <Ionicons name="close" size={22} color={green} /></Pressable></View>
          {originControls}
          {filterControls}
          <Button label={'Show ' + filtered.length + (filtered.length === 1 ? ' place' : ' places')} onPress={() => setFiltersOpen(false)} />
        </ScrollView>
      </View>
    </Modal>

    <Modal visible={Boolean(selected)} animationType="slide" onRequestClose={() => viewer !== undefined ? setViewer(undefined) : closeDetails()}>
      <View style={[s.shell, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        {selected && <Details r={selected} state={detail} origin={origin ?? city.point} originLabel={origin ? originLabel : 'center of ' + city.title}
          directionsFrom={mode === 'me' ? undefined : origin} time={times[selected.id]} routesOff={routesOff}
          favorite={favorites.includes(selected.id)} onFavorite={() => toggleFavorite(selected)} onReserve={() => reserve(selected)}
          onClose={closeDetails} onPhoto={setViewer} liveMap={liveMap} googleProvider={googleProvider}
          tripTitle={props.tripTitle} dayPicker={props.dayPicker} day={props.day}
          onAddToTrip={() => { const r = selected; closeDetails(); props.onAddToTrip(r); }} />}
      </View>
      {selected && viewer !== undefined && <PhotoViewer place={selected} start={viewer} onClose={() => setViewer(undefined)} />}
    </Modal>
  </View>;
}

// ---- Details page ----
function Details({ r, state, origin, originLabel, directionsFrom, time, routesOff, favorite, onFavorite, onReserve, onClose, onPhoto,
  liveMap, googleProvider, tripTitle, dayPicker, day, onAddToTrip }: {
  r: Restaurant; state?: 'loading' | 'ready' | 'error'; origin: Point; originLabel: string; directionsFrom?: Point;
  time?: TravelTime; routesOff: boolean; favorite: boolean; onFavorite: () => void; onReserve: () => void; onClose: () => void;
  onPhoto: (index: number) => void; liveMap: boolean; googleProvider: boolean; tripTitle: string; dayPicker: ReactNode; day: number;
  onAddToTrip: () => void;
}) {
  const call = phoneLink(r);
  const price = priceLabel(r);
  const walkable = distanceMiles(origin, r.point) < 1;
  const today = todayIndex(r);
  const serves = ([['breakfast', 'Breakfast'], ['brunch', 'Brunch'], ['lunch', 'Lunch'], ['dinner', 'Dinner']] as const)
    .filter(([key]) => r.serves?.[key] === true).map(([, label]) => label);
  const reviewsLink = r.links?.reviews ?? r.map;
  return <ScrollView contentContainerStyle={s.content}>
    <View style={s.modalHeader}>
      <Text style={s.detailTitle}>{r.title}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={s.close}><Ionicons name="close" size={22} color={green} /></Pressable>
    </View>
    <Gallery place={r} onOpen={onPhoto} />
    {(!!r.cuisine || !!price) && <Text style={s.meta}>{[r.cuisine, price].filter(Boolean).join('  ·  ')}</Text>}
    <RatingLine r={r} large />
    <StatusLine r={r} />
    <TravelLine r={r} origin={origin} originLabel={originLabel} time={time} routesOff={routesOff} />
    <View style={s.actions}>
      <IconAction icon="navigate" label="Directions" onPress={() => openUrl(directionsUrl(r, directionsFrom, walkable ? 'walking' : 'driving'))} />
      <IconAction icon="call" label={call ? 'Call' : 'No phone'} disabled={!call} onPress={() => openUrl(call)} />
      <IconAction icon="globe-outline" label={r.website ? 'Website' : 'No website'} disabled={!r.website} onPress={() => openUrl(r.website)} />
      <IconAction icon={favorite ? 'heart' : 'heart-outline'} label={favorite ? 'Saved' : 'Save'} on={favorite} onPress={onFavorite} />
    </View>
    {r.reservable === true && <Button icon="calendar-outline" label="Reserve a table" onPress={onReserve} />}
    {!!r.summary && <View style={s.box}><Text style={s.body}>{r.summary}</Text><Text style={s.faint}>Summary from Google</Text></View>}

    <View style={s.box}>
      {!!r.address && <Pressable accessibilityRole="link" onPress={() => openUrl(r.links?.place ?? r.map)} style={s.infoRow}>
        <Ionicons name="location-outline" size={19} color={green} /><Text style={[s.body, s.flex]}>{r.address}</Text></Pressable>}
      {!!call && <Pressable accessibilityRole="link" onPress={() => openUrl(call)} style={s.infoRow}>
        <Ionicons name="call-outline" size={19} color={green} /><Text style={[s.body, s.flex]}>{r.phone ?? r.intlPhone}</Text></Pressable>}
      {!!r.website && <Pressable accessibilityRole="link" onPress={() => openUrl(r.website)} style={s.infoRow}>
        <Ionicons name="globe-outline" size={19} color={green} /><Text style={[s.linkBody, s.flex]} numberOfLines={1}>{domain(r.website)}</Text></Pressable>}
      {time?.drive !== undefined && <View style={s.infoRow}><Ionicons name="car-outline" size={19} color={green} />
        <Text style={[s.body, s.flex]}>{formatDuration(time.drive)} drive{time.driveMeters ? ' · ' + formatMiles(time.driveMeters / 1000 / MILE_KM) + ' by road' : ''}</Text></View>}
      {time?.walk !== undefined && <View style={s.infoRow}><Ionicons name="walk-outline" size={19} color={green} />
        <Text style={[s.body, s.flex]}>{formatDuration(time.walk)} walk</Text></View>}
      {(time?.drive !== undefined || time?.walk !== undefined) && <Text style={s.faint}>Estimated without live traffic, from {originLabel}.</Text>}
    </View>

    {!!r.hours?.length && <View style={s.box}>
      <Text style={s.subheading}>Hours</Text>
      {r.hours.map((line, i) => <Text key={i} style={i === today ? s.today : s.body}>{line}</Text>)}
      <Text style={s.faint}>Shown in the restaurant’s local time.</Text>
    </View>}

    {(r.dineIn !== undefined || r.takeout !== undefined || r.delivery !== undefined || serves.length > 0 || vegetarianFriendly(r)) && <View style={s.box}>
      <Text style={s.subheading}>Service</Text>
      <Services r={r} />
      {!!serves.length && <Text style={s.body}>Serves {serves.join(', ').toLowerCase()}</Text>}
      {vegetarianFriendly(r) && <Text style={s.body}>Vegetarian options</Text>}
    </View>}

    <Text style={s.subheading}>Location</Text>
    {liveMap ? <View style={s.detailMap}>
      <MapView style={StyleSheet.absoluteFill} provider={googleProvider ? PROVIDER_GOOGLE : undefined} toolbarEnabled={false}
        initialRegion={{ ...r.point, latitudeDelta: 0.012, longitudeDelta: 0.012 }} accessibilityLabel={'Map showing ' + r.title}>
        <Marker coordinate={r.point} title={r.title} pinColor="#ce7b40" />
      </MapView>
    </View> : null}
    <Button secondary icon="map-outline" label="View on Google Maps" onPress={() => openUrl(r.links?.place ?? r.map ?? mapSearch(r.title))} />

    <Text style={s.subheading}>Reviews</Text>
    {r.rating !== undefined && <RatingLine r={r} large />}
    {state === 'loading' && !r.reviewList && <ActivityIndicator color={green} />}
    {state === 'error' && !r.reviewList && <Text style={s.muted}>Reviews couldn’t be loaded. Close and reopen to try again.</Text>}
    {state === 'ready' && !r.reviewList?.length && <Text style={s.muted}>Google has no written reviews for this place yet.</Text>}
    {r.reviewList?.map((review, i) => <ReviewCard key={i} review={review} />)}
    {!!r.reviewList?.length && <Text style={s.faint}>Reviews from Google, up to 5 as Google selects them.</Text>}
    {!!reviewsLink && <Button secondary icon="chatbubbles-outline" label="Read all reviews on Google Maps" onPress={() => openUrl(reviewsLink)} />}

    <View style={s.box}>
      <Text style={s.subheading}>Add to {tripTitle}</Text>
      {dayPicker}
      <Button icon="add-circle-outline" label={'Add to day ' + day} onPress={onAddToTrip} />
    </View>
    <Text style={s.attribution}>Google Maps</Text>
  </ScrollView>;
}
function ReviewCard({ review }: { review: NonNullable<Restaurant['reviewList']>[number] }) {
  const [expanded, setExpanded] = useState(false);
  const long = (review.text?.length ?? 0) > 240;
  return <View style={s.box}>
    <View style={s.inline}>
      {review.authorPhoto ? <Image source={{ uri: review.authorPhoto }} style={s.avatar} cachePolicy="memory" accessibilityIgnoresInvertColors /> :
        <View style={[s.avatar, s.avatarEmpty]}><Ionicons name="person" size={16} color="#5f7f71" /></View>}
      <View style={s.flex}>
        <Text style={[s.reviewAuthor, !!review.authorUri && s.underline]} accessibilityRole={review.authorUri ? 'link' : undefined}
          onPress={review.authorUri ? () => openUrl(review.authorUri) : undefined}>{review.author}</Text>
        <View style={s.inline}>
          {review.rating !== undefined && <Stars rating={review.rating} size={12} />}
          {!!review.when && <Text style={s.faint}>{review.when}</Text>}
        </View>
      </View>
    </View>
    {!!review.text && <Text style={s.body} numberOfLines={expanded ? undefined : 5}>{review.text}</Text>}
    <View style={s.inline}>
      {long && <Pressable accessibilityRole="button" onPress={() => setExpanded(e => !e)}><Text style={s.link}>{expanded ? 'Show less' : 'Read more'}</Text></Pressable>}
      {!!review.link && <Pressable accessibilityRole="link" onPress={() => openUrl(review.link)}><Text style={s.link}>View on Google Maps</Text></Pressable>}
    </View>
  </View>;
}

const s = StyleSheet.create({
  shell: { flex: 1, backgroundColor: '#f6f6ef' }, flex: { flex: 1 }, flexShrink: { flexShrink: 1 }, dim: { opacity: 0.4 },
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 18, paddingBottom: 28, gap: 12 },
  pad: { paddingHorizontal: 14, paddingBottom: 8 }, spinner: { marginVertical: 20 },
  heading: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 27, color: green, fontWeight: '700', flexShrink: 1 },
  detailTitle: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 31, color: green, fontWeight: '700', flexShrink: 1, flex: 1 },
  subheading: { fontSize: 18, color: green, fontWeight: '800', marginTop: 4 },
  label: { color: '#45633d', fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: -4 },
  muted: { color: '#526660', fontSize: 14, lineHeight: 20 }, faint: { color: '#6c7c76', fontSize: 12, lineHeight: 17 },
  body: { color: '#22392f', fontSize: 15, lineHeight: 21 }, today: { color: green, fontSize: 15, lineHeight: 21, fontWeight: '800' },
  error: { color: '#a33535', fontSize: 14, lineHeight: 20 }, small: { fontSize: 13, lineHeight: 18 },
  open: { color: '#1d7a46', fontWeight: '800' }, closed: { color: '#b0413e', fontWeight: '800' },
  link: { color: green, fontWeight: '800', textDecorationLine: 'underline', fontSize: 14 },
  linkBody: { color: green, fontSize: 15, fontWeight: '700', textDecorationLine: 'underline' }, underline: { textDecorationLine: 'underline' },
  meta: { color: '#7a5a1f', fontSize: 13, fontWeight: '700' },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  stars: { flexDirection: 'row', gap: 1 },
  ratingValue: { color: '#193a32', fontWeight: '800', fontSize: 14 }, ratingLarge: { fontSize: 20 },
  travel: { color: '#45633d', fontSize: 13, fontWeight: '700' },
  chipScroll: { marginHorizontal: -18, flexGrow: 0 }, chipRow: { gap: 7, paddingHorizontal: 18, alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 24, backgroundColor: '#e7eee2', paddingHorizontal: 12, minHeight: 38 },
  chipOn: { backgroundColor: green }, chipText: { fontSize: 13, fontWeight: '700', color: green }, chipTextOn: { fontSize: 13, fontWeight: '700', color: '#fff' },
  segment: { flexDirection: 'row', backgroundColor: '#e7eee2', borderRadius: 14, padding: 3, alignSelf: 'flex-start' },
  segmentItem: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 13, minHeight: 36, borderRadius: 11 },
  segmentOn: { backgroundColor: green },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: '#cedbd0', borderRadius: 14, paddingHorizontal: 12, minHeight: 46 },
  searchInput: { flex: 1, color: '#193a32', fontSize: 16, paddingVertical: 10 },
  clear: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, backgroundColor: '#fff', borderRadius: 15, borderWidth: 1, borderColor: '#e7ebe3', flexWrap: 'wrap' },
  count: { color: '#45633d', fontSize: 13, fontWeight: '700' },
  card: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#e7ebe3', overflow: 'hidden' },
  cardPhoto: { height: 172, backgroundColor: '#ecf0e6' },
  cardBody: { padding: 14, gap: 5 },
  cardTitle: { color: '#193a32', fontSize: 18, fontWeight: '800' },
  statusPill: { position: 'absolute', top: 10, left: 10, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4 },
  pillOpen: { backgroundColor: '#1d7a46' }, pillClosed: { backgroundColor: '#9b3b38' }, pillUnknown: { backgroundColor: 'rgba(0,0,0,0.5)' },
  pillText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  heartWrap: { position: 'absolute', top: 8, right: 8 },
  heart: { width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(255,255,255,0.94)', alignItems: 'center', justifyContent: 'center' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: '#e4eddd', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  badgeOff: { backgroundColor: '#f3ecea' }, badgeText: { color: green, fontSize: 12, fontWeight: '700' },
  badgeTextOff: { color: '#8a6a6a', fontSize: 12, fontWeight: '600', textDecorationLine: 'line-through' },
  contactRow: { flexDirection: 'row', gap: 14, marginTop: 3, alignItems: 'center' },
  contact: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28 },
  contactText: { color: green, fontSize: 13, fontWeight: '700' },
  footer: { gap: 10, alignItems: 'stretch', paddingVertical: 6 },
  button: { flexDirection: 'row', gap: 7, paddingVertical: 12, paddingHorizontal: 14, minHeight: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: green, borderRadius: 14 },
  buttonSecondary: { backgroundColor: '#e7eee2' }, buttonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  buttonTextSecondary: { color: green, fontWeight: '800', fontSize: 15 },
  actions: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  iconAction: { alignItems: 'center', gap: 5, flex: 1 },
  iconCircle: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  iconCircleOn: { backgroundColor: '#d0483e' },
  iconLabel: { color: green, fontSize: 12, fontWeight: '700' },
  box: { gap: 8, padding: 14, backgroundColor: '#fff', borderRadius: 17, borderWidth: 1, borderColor: '#e7ebe3' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 34 },
  detailMap: { height: 220, borderRadius: 18, overflow: 'hidden', backgroundColor: '#ecf0e6' },
  avatar: { width: 34, height: 34, borderRadius: 17 }, avatarEmpty: { backgroundColor: '#e4ece0', alignItems: 'center', justifyContent: 'center' },
  reviewAuthor: { color: '#193a32', fontWeight: '800', fontSize: 14 },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  attribution: { color: '#5a6965', fontSize: 12, fontWeight: '700', alignSelf: 'flex-end' },
  sampleRow: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#fff', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#e7ebe3' },
  mapBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 10, paddingBottom: 6 },
  mapTitleRow: { paddingHorizontal: 14, paddingBottom: 8 },
  mapTitle: { color: green, fontSize: 16, fontWeight: '800' },
  searchArea: { position: 'absolute', top: 12, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#fff', borderRadius: 22, paddingHorizontal: 16, minHeight: 42, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 4 },
  mapStatus: { position: 'absolute', bottom: 14, left: 14, right: 14, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(255,255,255,0.96)', borderRadius: 14, paddingHorizontal: 12, minHeight: 42, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 5, elevation: 3 },
  mapStatusText: { flex: 1, color: green, fontSize: 13, fontWeight: '700' },
  mapAttribution: { position: 'absolute', top: 8, right: 10, color: '#3c4b46', fontSize: 11, fontWeight: '700', backgroundColor: 'rgba(255,255,255,0.8)', paddingHorizontal: 5, borderRadius: 5 },
  previewWrap: { position: 'absolute', left: 12, right: 12, bottom: 0 },
  preview: { flexDirection: 'row', gap: 11, backgroundColor: '#fff', borderRadius: 18, padding: 11, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 6 },
  previewPhoto: { width: 92, height: 104, borderRadius: 13, overflow: 'hidden', backgroundColor: '#ecf0e6' },
  previewTitle: { color: '#193a32', fontSize: 16, fontWeight: '800' },
  previewSide: { justifyContent: 'space-between', alignItems: 'center' },
});
