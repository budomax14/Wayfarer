import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Linking, Modal, Platform, Pressable,
  ScrollView, StatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import MapView, { Marker, PROVIDER_GOOGLE } from 'react-native-maps';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import {
  addDay, addDays, addStop, apiUrl, dayDiff, applySuggestions, suggestPlan, Suggestion, categories, Category, checkTripDates, closing, dayLabel, Destination, destinations,
  distance, examples, ExplorePage, lodgingUrl, mergePlaces, PageCursor, Sort, sortPlaces, sorts, mapPlace, mapSearch, migrateV1, moveStopToDay, newId, Place, reason, recommended,
  removeDay, removeStop, reorderStop, request, todayString, Trip, tripDates, tripDays, withDates,
  Saved, checkStopTimes, formatTime, TripReminder,
  checkLeaveHome, formatDate, HomeMode, homeModes, LeaveHome, leaveHomeAt, leaveHomeReminder, momentOf, PlaceRef,
} from './src/travel';
import type { RouteOption } from './src/transit';
import {
  clockText, dayThatFits, orderByRoute, PlanHelpers, planDay as planTripDay, problemText, Slot, SPEND_OPTIONS, spendText, tripReminders,
} from './src/dayplan';
import { DateField, TimeField } from './src/DatePicker';
import { notificationsAllowed, syncTripReminders } from './src/reminders';
import { StopSheet } from './src/StopSheet';
import { stillNeedsTicket } from './src/tickets';
import { CoverImage, Gallery, HeroCover, LazyScrollView, PhotoCredit, PhotoViewer, useCover } from './src/photos';
import { Dining } from './src/Dining';
import { Transport } from './src/Transport';
import { Events, eventWhen } from './src/Events';
import { openInApp } from './src/browser';
import { useDeviceLocation } from './src/location';

type Tab = 'Explore' | 'Dining' | 'Events' | 'Map' | 'Itinerary' | 'Transport' | 'Stays';
type Icon = keyof typeof Ionicons.glyphMap;
/** The trip form. `stops` is a draft of the trip's places and their times, saved with the trip. */
type Editor = {
  id?: string; name: string; start: string; end: string; error: string; stops: Saved[];
  query: string; results?: Place[]; searching: boolean; searchError: string;
  home: HomeDraft;
  /** Where the traveler is staying; each day's route starts here. */
  stay?: PlaceRef;
};
/** The "leave home" reminder in the trip form. `custom` is set once the traveler adjusts Google's travel time. */
type HomeDraft = {
  on: boolean; home?: PlaceRef; to?: PlaceRef; date: string; time: string; mode: HomeMode; minutes: number; buffer: number;
  custom: boolean; estimates?: Partial<Record<HomeMode, number>>; routing: boolean; routeError: string;
};
const modeLabels: Record<HomeMode, string> = { Drive: 'Driving', Transit: 'Transit', Walk: 'Walking' };
const buffers: [string, number][] = [['On time', 0], ['15 min early', 15], ['30 min early', 30], ['1 hr early', 60], ['2 hr early', 120]];
type Planner = { interests: Category[]; perDay: number; loading: boolean; error: string; suggestions?: Suggestion[] };
const STORAGE_KEY = 'wayfarer-trips-v2';
const LEGACY_KEY = 'wayfarer-itineraries-v1';
const BACKUP_KEY = 'wayfarer-trips-v2-unreadable';
const tabs: [Tab, Icon][] = [
  ['Explore', 'compass-outline'], ['Dining', 'restaurant-outline'], ['Events', 'ticket-outline'], ['Map', 'map-outline'], ['Itinerary', 'calendar-outline'],
  ['Transport', 'train-outline'], ['Stays', 'bed-outline'],
];
const categoryIcons: Record<Category, Icon> = {
  Attractions: 'sparkles-outline', Museums: 'business-outline', Food: 'restaurant-outline', Outdoors: 'leaf-outline',
};
const green = '#123b34';
function open(url: string) {
  if (!/^https:\/\//i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
}
/**
 * Full-screen modal content padded by the device's safe area. SafeAreaView can report zero insets inside
 * a Modal on iOS, so this uses the insets measured by the root SafeAreaProvider instead.
 */
function ModalScreen({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={[s.shell, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
    {children}
  </View>;
}
function Action({ label, onPress, small = false, secondary = false }: {
  label: string; onPress: () => void; small?: boolean; secondary?: boolean;
}) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[s.action, small && s.small, secondary && s.secondary]}>
    <Text style={secondary ? s.secondaryText : s.actionText}>{label}</Text>
  </Pressable>;
}
function Chips<T extends string>({ values, selected, onSelect }: { values: T[]; selected: T; onSelect: (value: T) => void }) {
  return <View style={s.chips}>{values.map(value =>
    <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: value === selected }}
      onPress={() => onSelect(value)} style={[s.chip, value === selected && s.chipOn]}>
      <Text style={value === selected ? s.chipTextOn : s.chipText}>{value}</Text>
    </Pressable>)}</View>;
}
function MultiChips<T extends string>({ values, selected, onChange }: { values: T[]; selected: T[]; onChange: (value: T[]) => void }) {
  return <View style={s.chips}>{values.map(value => {
    const on = selected.includes(value);
    return <Pressable key={value} accessibilityRole="checkbox" accessibilityState={{ checked: on }}
      onPress={() => onChange(on ? selected.filter(v => v !== value) : [...selected, value])} style={[s.chip, on && s.chipOn]}>
      <Text style={on ? s.chipTextOn : s.chipText}>{on ? '✓ ' : ''}{value}</Text>
    </Pressable>;
  })}</View>;
}
function Field({ value, change, placeholder, label, maxLength }: {
  value: string; change: (value: string) => void; placeholder: string; label?: string; maxLength?: number;
}) {
  return <View style={s.field}>
    {label && <Text style={s.label}>{label}</Text>}
    <TextInput accessibilityLabel={label || placeholder} value={value} onChangeText={change} autoCorrect={false}
      maxLength={maxLength} placeholder={placeholder} placeholderTextColor="#64736e" style={s.input} />
  </View>;
}
function Stepper({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (value: number) => void;
}) {
  return <View style={s.field}>
    <Text style={s.label}>{label}</Text>
    <View style={s.stepper}>
      <Pressable accessibilityRole="button" accessibilityLabel={'Fewer ' + label.toLowerCase()} disabled={value <= min}
        onPress={() => onChange(value - 1)} style={[s.stepButton, value <= min && s.dim]}>
        <Ionicons name="remove" size={20} color={green} /></Pressable>
      <Text style={s.stepValue} accessibilityLiveRegion="polite">{value}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={'More ' + label.toLowerCase()} disabled={value >= max}
        onPress={() => onChange(value + 1)} style={[s.stepButton, value >= max && s.dim]}>
        <Ionicons name="add" size={20} color={green} /></Pressable>
    </View>
  </View>;
}
/** A search box for any address or place (not limited to the destination), with optional suggestions while it's empty. */
function PlaceSearch({ label, placeholder, suggestions = [], near, onPick }: {
  label: string; placeholder: string; suggestions?: Place[]; onPick: (place: Place) => void;
  /** Searches around this area (e.g. "Toronto, Ontario, Canada") instead of anywhere. */
  near?: string;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const q = query.trim();
  useEffect(() => {
    if (!apiUrl || q.length < 3) return;
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      request<Place[]>('/address', { query: near ? q + ', ' + near : q }, controller.signal)
        .then(found => { if (!controller.signal.aborted) setResults(found); })
        .catch(e => { if (!controller.signal.aborted) setError(e.message); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [q, near]);
  const shown = apiUrl && q.length >= 3 ? results ?? [] : suggestions.filter(p => !q || p.title.toLowerCase().includes(q.toLowerCase()));
  return <>
    <Field label={label} placeholder={placeholder} value={query}
      change={value => { setQuery(value); setResults(undefined); setError(''); setSearching(false); }} />
    {searching && <ActivityIndicator color={green} />}
    {!!error && <Text style={s.error}>{error}</Text>}
    {apiUrl && q.length >= 3 && results?.length === 0 && <Text style={s.muted}>No matches found. Try a more specific search.</Text>}
    {shown.slice(0, 6).map(place => <PlaceRow key={place.id} place={place} photo={false} onPress={() => onPick(place)} />)}
    {apiUrl && shown.some(p => !p.example) && <Text style={s.attribution}>Google Maps</Text>}
  </>;
}
/** A place's worked-out times on its day, and a warning with a day where it fits when it would close first. */
function PlanNote({ slot, weekday, fits, onMove }: { slot: Slot; weekday?: string; fits?: number; onMove: (day: number) => void }) {
  return <>
    {slot.arrive !== undefined && <Text style={s.muted}>
      {'Arrive about ' + clockText(slot.arrive) + (slot.opensAt !== undefined ? ' (opens then)' : '') +
        (slot.leave !== undefined ? '  ·  leave about ' + clockText(slot.leave) : '') + (slot.travel ? '  ·  ~' + slot.travel + ' min to get there' : '')}
    </Text>}
    {slot.problem && <View style={s.warning}>
      <Ionicons name="warning-outline" size={18} color="#a33535" />
      <View style={s.flex}>
        <Text style={s.error}>{problemText(slot.problem, weekday)}</Text>
        <Text style={s.muted}>{fits ? 'It fits on day ' + fits + '.' : 'Try spending less time here, heading out earlier, or another day.'}</Text>
      </View>
      {!!fits && <Action small label={'Move to day ' + fits} onPress={() => onMove(fits)} />}
    </View>}
  </>;
}
/** Shown on a planned place that needs a ticket the traveler doesn't have yet. */
function TicketNote({ onOpen }: { onOpen?: () => void }) {
  return <View style={s.warning}>
    <Ionicons name="ticket-outline" size={18} color="#a33535" />
    <Text style={[s.error, s.flex]}>Ticket needed. Buy it before you go.</Text>
    {onOpen && <Action small label="Tickets" onPress={onOpen} />}
  </View>;
}
/** A tappable place with its cover photo. `photo={false}` shows an icon instead (used for transit stops). */
function PlaceRow({ place, icon = 'location-outline', note, detail, onPress, photo = true }: {
  place: Place; icon?: Icon; note?: string; detail?: string; onPress?: () => void; photo?: boolean;
}) {
  const cover = useCover(place, photo);
  return <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress} style={s.row} onPress={onPress}>
    {photo ? <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={s.thumb}>
      <CoverImage {...cover} icon={icon} label={'Photo of ' + place.title} />
    </View> : <View style={s.rowIcon}><Ionicons name={icon} color={green} size={20} /></View>}
    <View style={s.flex}>
      <Text style={s.rowTitle}>{place.title}</Text>
      {!!place.address && <Text style={s.muted} numberOfLines={2}>{place.address}</Text>}
      {!!note && <Text style={s.note}>{note}</Text>}
      {!!detail && <Text style={s.why}>{detail}</Text>}
      <PhotoCredit photo={cover.photo} />
    </View>
    {!!onPress && <Ionicons name="chevron-forward" size={17} color="#61736c" />}
  </Pressable>;
}
/** A saved trip in "Your trips", with its destination's cover photo. */
function TripRow({ title, place, details, stops, onPress }: {
  title: string; place?: Place; details: string; stops: number; onPress: () => void;
}) {
  const cover = useCover(place);
  return <Pressable accessibilityRole="button" style={s.row} onPress={onPress}>
    <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={s.thumb}>
      <CoverImage {...cover} icon="airplane-outline" label={place ? 'Photo of ' + place.title : undefined} />
    </View>
    <View style={s.flex}>
      <Text style={s.rowTitle}>{title}</Text>
      <Text style={s.muted}>{details}</Text>
      <Text style={s.note}>{stops} {stops === 1 ? 'stop' : 'stops'}</Text>
      <PhotoCredit photo={cover.photo} />
    </View>
    <Ionicons name="chevron-forward" size={17} color="#61736c" />
  </Pressable>;
}
const summary = (p: Place) => p.event ? eventWhen(p) : [
  p.rating !== undefined ? '★ ' + p.rating.toFixed(1) + (p.reviews ? ' (' + p.reviews.toLocaleString() + (p.reviews === 1 ? ' review)' : ' reviews)') : '') :
    p.example ? '' : 'No ratings yet',
  p.example ? 'Sample place' : closing(p),
].filter(Boolean).join('  ·  ');
const validTrip = (t: any): t is Trip => Boolean(t && typeof t.id === 'string' && typeof t.destinationId === 'string' &&
  Array.isArray(t.stops) && Number.isInteger(t.days));

function TravelApp() {
  const [city, setCity] = useState<Destination>(destinations[0]);
  const [tab, setTab] = useState<Tab>('Explore');
  // Dining stays mounted after its first visit so its results and location survive tab switches.
  const [diningOpened, setDiningOpened] = useState(false);
  useEffect(() => { if (tab === 'Dining') setDiningOpened(true); }, [tab]);
  // Transport also stays mounted, so saved-route checks and live boards keep their state.
  const [transportOpened, setTransportOpened] = useState(false);
  useEffect(() => { if (tab === 'Transport') setTransportOpened(true); }, [tab]);
  // Events also stays mounted so its results survive tab switches.
  const [eventsOpened, setEventsOpened] = useState(false);
  useEffect(() => { if (tab === 'Events') setEventsOpened(true); }, [tab]);
  const [category, setCategory] = useState<Category>('Attractions');
  const [livePlaces, setLivePlaces] = useState<Place[]>();
  const [loading, setLoading] = useState(false);
  const [exploreError, setExploreError] = useState('');
  const [nextPage, setNextPage] = useState<PageCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [sort, setSort] = useState<Sort>('Recommended');
  // Changes whenever the destination or category changes, so a late "Show more" answer is ignored.
  const exploreRun = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<Place>();
  // Index of the photo open full screen on the place details page.
  const [viewer, setViewer] = useState<number>();
  useEffect(() => setViewer(undefined), [selected?.id]);
  const [picker, setPicker] = useState<'destination' | 'address'>();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<Place[]>();
  const [searchError, setSearchError] = useState('');
  const [searching, setSearching] = useState(false);
  const [stay, setStay] = useState<Place>();
  // The traveler's live position on the Map tab, and a request to center the map on it once it is known.
  const { loc, locate, blocked, openSettings } = useDeviceLocation();
  const mapRef = useRef<MapView>(null);
  const centerOnMe = useRef(false);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [activeTripId, setActiveTripId] = useState<string>();
  const [editor, setEditor] = useState<Editor>();
  const [planner, setPlanner] = useState<Planner>();
  const [openNow, setOpenNow] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [cache, setCache] = useState<Record<string, Place>>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [planDay, setPlanDay] = useState('1');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [guests, setGuests] = useState(2);
  const [storageError, setStorageError] = useState('');
  const [lodgingError, setLodgingError] = useState('');
  // Bumped when notification permission is granted so trip reminders are scheduled straight away.
  const [reminderTick, setReminderTick] = useState(0);
  const reminderSignature = useRef<string | undefined>(undefined);
  // The place on the active trip whose details are open, and how the trip's places are listed.
  const [sheet, setSheet] = useState<string>();
  const [listView, setListView] = useState<'By day' | 'All places'>('By day');
  // False when saved trips could not be read, so an empty list never overwrites them.
  const persist = useRef(true);
  // A live destination from the last session that is still being reloaded; saved in place of the current city until then.
  const restoring = useRef<string | undefined>(undefined);
  const cityTrips = trips.filter(t => t.destinationId === city.id);
  const trip = cityTrips.find(t => t.id === activeTripId) ?? cityTrips[0];
  const days = trip ? tripDays(trip) : 1;
  const day = Math.min(Math.max(1, Number(planDay) || 1), days);
  // With a Places service, wait for live results instead of flashing the sample guide (and fetching its photos).
  // The sample guide still shows if the live search fails.
  const allPlaces = livePlaces ?? (apiUrl && !exploreError ? [] : examples(city.id, category));
  // Sample places have no hours, so Open Now only applies to live results.
  const places = openNow && livePlaces ? allPlaces.filter(place => place.open === true) : allPlaces;
  const picks = sort === 'Recommended' ? recommended(places) : [];
  const more = sortPlaces(places, sort).filter(place => !picks.includes(place));
  const cityLabel = [city.title, city.region || (city.address !== city.title ? city.address : '')].filter(Boolean).join(', ');
  const destinationOf = (t: Trip): Destination | undefined => t.example ?? (t.destinationId === city.id ? city : cache[t.destinationId]);
  const tripName = (t: Trip) => t.name.trim() || 'Trip to ' + (destinationOf(t)?.title ?? 'your destination');
  /** The destination's UTC offset in minutes, from the destination or any of the trip's places, when Google gave one. */
  const tripOffset = (t: Trip) => destinationOf(t)?.offset ?? t.stops.map(stop => cache[stop.id]?.offset).find(o => o !== undefined);
  const placeOfStop = (stop: { id: string; example?: Place }) => stop.example ?? cache[stop.id];
  /** Planning helpers for a trip: each day's route starts at the trip's stay. */
  const planHelpers = (t: { stay?: PlaceRef }): PlanHelpers => ({ placeOf: placeOfStop, start: t.stay && placeOfStop(t.stay)?.point });
  const weekdayOf = (t: Trip, d: number) => t.start ?
    new Date(addDays(t.start, d - 1) + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' }) : undefined;
  const liveVisible = Boolean(livePlaces || selected && !selected.example || options?.some(p => !p.example) ||
    stay && !stay.example || (!city.example) || tab === 'Itinerary' && (trip?.stops.some(item => !item.example) || trips.some(t => !t.example)));

  useEffect(() => {
    let active = true;
    (async () => {
      let destinationId: string | undefined;
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          let stored: any;
          try { stored = JSON.parse(raw); } catch {
            // Keep the unreadable data under another key before new saves replace it.
            await AsyncStorage.setItem(BACKUP_KEY, raw);
            throw new Error('unreadable');
          }
          if (!active) return;
          setTrips(Array.isArray(stored.trips) ? stored.trips.filter(validTrip) : []);
          setActiveTripId(typeof stored.activeTripId === 'string' ? stored.activeTripId : undefined);
          destinationId = stored.destinationId;
        } else {
          // Version 1 kept one stop list per city. Convert it once; the old key is left in place as a backup.
          const legacy = await AsyncStorage.getItem(LEGACY_KEY);
          if (legacy && active) {
            const migrated = migrateV1(JSON.parse(legacy));
            setTrips(migrated.trips);
            destinationId = migrated.destinationId;
          }
        }
      } catch (error) {
        if (!active) return;
        if ((error as Error)?.message === 'unreadable') setStorageError('Saved trips could not be read. A copy was kept on this device.');
        else {
          persist.current = false;
          setStorageError('Saved trips could not be loaded. Changes won’t be saved until you restart the app.');
        }
      }
      if (!active) return;
      const featured = destinations.find(d => d.id === destinationId);
      if (featured) setCity(featured);
      else if (destinationId && apiUrl) restoring.current = destinationId;
      setHydrated(true);
      if (restoring.current) {
        const id = restoring.current;
        try {
          const place = await request<Place>('/place/' + encodeURIComponent(id));
          // Skip if the traveler already picked another destination.
          if (active && restoring.current === id) {
            restoring.current = undefined;
            setLivePlaces(undefined); setExploreError(''); setCity(place);
          }
        } catch {
          if (active) setStorageError('Your previous destination could not be reopened.');
        }
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (hydrated && persist.current) {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ trips, activeTripId, destinationId: restoring.current ?? city.id }))
        .catch(() => setStorageError('Trip changes could not be saved on this device.'));
    }
  }, [hydrated, trips, activeTripId, city.id]);

  useEffect(() => {
    if (!apiUrl) return;
    const controller = new AbortController();
    const run = ++exploreRun.current;
    setLoading(true);
    setExploreError(''); setMoreError(''); setNextPage(null); setLoadingMore(false);
    request<ExplorePage>('/explore/page', { point: city.point, category }, controller.signal)
      .then(result => {
        if (controller.signal.aborted || run !== exploreRun.current) return;
        setLivePlaces(result.places);
        setNextPage(result.next);
        setCache(old => ({ ...old, ...Object.fromEntries(result.places.map(p => [p.id, p])) }));
      }).catch(error => {
        if (!controller.signal.aborted) setExploreError(error.message);
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [city, category, refresh]);

  useEffect(() => {
    if (!picker || !apiUrl || query.trim().length < 3) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      const text = query.trim() + (picker === 'address' ? ', ' + cityLabel : '');
      request<Place[]>('/' + picker, { query: text }, controller.signal)
        .then(result => { if (!controller.signal.aborted) setOptions(result); })
        .catch(error => { if (!controller.signal.aborted) setSearchError(error.message); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [picker, query, cityLabel]);

  // Live stops and trip destinations are saved by place ID only; fetch their details when the itinerary is shown.
  useEffect(() => {
    if ((tab !== 'Itinerary' && tab !== 'Map') || !apiUrl) return;
    const controller = new AbortController();
    const wanted = [
      ...(trip?.stops ?? []).filter(item => !item.example).map(item => item.id),
      ...trips.filter(t => !t.example && t.destinationId !== city.id).map(t => t.destinationId),
    ];
    const batch = [...new Set(wanted)].filter(id => !cache[id] && !missing.includes(id)).slice(0, 8);
    if (!batch.length) return;
    void Promise.allSettled(batch.map(id =>
      request<Place>('/place/' + encodeURIComponent(id), undefined, controller.signal),
    )).then(results => {
      if (controller.signal.aborted) return;
      const loaded: Record<string, Place> = {};
      const failed: string[] = [];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') loaded[batch[i]] = result.value;
        else failed.push(batch[i]);
      });
      if (Object.keys(loaded).length) setCache(old => ({ ...old, ...loaded }));
      if (failed.length) setMissing(old => [...old, ...failed]);
    });
    return () => controller.abort();
  }, [tab, city.id, trip, trips, cache, missing]);

  // Place search in the trip form: live places in the destination, or the sample guide without a Places service.
  const editorQuery = editor ? editor.query.trim() : undefined;
  useEffect(() => {
    if (editorQuery === undefined || !apiUrl || editorQuery.length < 3) return;
    const controller = new AbortController();
    setEditor(old => old && { ...old, searching: true, searchError: '' });
    const timer = setTimeout(() => {
      request<Place[]>('/address', { query: editorQuery + ', ' + cityLabel }, controller.signal)
        .then(results => { if (!controller.signal.aborted) setEditor(old => old && { ...old, results, searching: false }); })
        .catch(error => { if (!controller.signal.aborted) setEditor(old => old && { ...old, searchError: error.message, searching: false }); });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [editorQuery, cityLabel]);

  // Travel time from home in the trip form: one Google route lookup per home, destination and day; each mode's time is kept.
  const homePlan = editor?.home;
  const homePoint = homePlan?.on && homePlan.home ? (homePlan.home.example ?? cache[homePlan.home.id])?.point : undefined;
  const toPoint = homePlan?.on && homePlan.to ? (homePlan.to.example ?? cache[homePlan.to.id])?.point : undefined;
  const homeRouteKey = homePoint && toPoint ? [homePlan!.home!.id, homePlan!.to!.id, homePlan!.date].join('|') : '';
  useEffect(() => {
    if (!homeRouteKey || !apiUrl || !homePoint || !toPoint) return;
    const controller = new AbortController();
    // Ask for travel around the arrival time when it is within Google's range; otherwise for now.
    // (Departing an hour before the arrival time; the result's duration is what's used.)
    const arrive = homePlan!.date && homePlan!.time ? momentOf(homePlan!.date, homePlan!.time) - 3600000 : NaN;
    const departAt = arrive > Date.now() && arrive < Date.now() + 90 * 86400000 ? new Date(arrive).toISOString() : undefined;
    changeHome({ routing: true, routeError: '' });
    request<{ options: RouteOption[] }>('/transit/plan', { origin: homePoint, destination: toPoint, ...(departAt ? { departAt } : {}) }, controller.signal)
      .then(({ options }) => {
        if (controller.signal.aborted) return;
        const best = (match: (mode: string) => boolean) => {
          const seconds = options.filter(o => match(o.mode)).map(o => o.seconds);
          return seconds.length ? Math.ceil(Math.min(...seconds) / 60) : undefined;
        };
        const estimates: Partial<Record<HomeMode, number>> = {
          Drive: best(m => m === 'Drive'), Walk: best(m => m === 'Walk'),
          Transit: best(m => !['Walk', 'Cycle', 'Drive', 'Car rental'].includes(m)),
        };
        setEditor(old => old && { ...old, home: { ...old.home, estimates, routing: false,
          minutes: old.home.custom ? old.home.minutes : estimates[old.home.mode] ?? old.home.minutes } });
      })
      .catch(error => { if (!controller.signal.aborted) changeHome({ routing: false, routeError: error.message }); });
    return () => controller.abort();
  }, [homeRouteKey]);

  // Keep scheduled reminders in step with every trip's stop times (head out, and leave for the next stop).
  useEffect(() => {
    if (!hydrated) return;
    // Every place on a dated trip with planned times is needed: its position and hours shape the day's times.
    const timedStops = trips.filter(t => t.start && t.stops.some(stop => stop.depart || stop.leave))
      .flatMap(t => [...t.stops, ...(t.stay ? [t.stay] : [])]);
    // Load names of live stops first so reminders don't go out as "your next stop".
    const homeTargets = trips.flatMap(t => t.leaveHome ? [t.leaveHome.to] : []);
    const unnamed = [...new Set([...timedStops, ...homeTargets].filter(stop => !stop.example && !cache[stop.id] && !missing.includes(stop.id)).map(stop => stop.id))];
    const controller = new AbortController();
    if (unnamed.length && apiUrl) {
      const batch = unnamed.slice(0, 8);
      void Promise.allSettled(batch.map(id => request<Place>('/place/' + encodeURIComponent(id), undefined, controller.signal)))
        .then(results => {
          if (controller.signal.aborted) return;
          const loaded: Record<string, Place> = {};
          const failed: string[] = [];
          results.forEach((result, i) => { if (result.status === 'fulfilled') loaded[batch[i]] = result.value; else failed.push(batch[i]); });
          if (Object.keys(loaded).length) setCache(old => ({ ...old, ...loaded }));
          if (failed.length) setMissing(old => [...old, ...failed]);
        });
      return () => controller.abort();
    }
    const wanted: TripReminder[] = trips.flatMap(t => {
      const home = t.leaveHome && leaveHomeReminder(t, t.leaveHome.to.example?.title ?? cache[t.leaveHome.to.id]?.title);
      return [...tripReminders(t, tripName(t), stop => placeOfStop(stop)?.title, tripOffset(t), planHelpers(t)), ...(home ? [home] : [])];
    }).sort((a, b) => a.at - b.at);
    const signature = JSON.stringify(wanted) + '|' + reminderTick;
    if (signature === reminderSignature.current) return;
    const timer = setTimeout(() => {
      syncTripReminders(wanted).then(() => { reminderSignature.current = signature; })
        .catch(() => setStorageError('Trip reminders could not be scheduled on this device.'));
    }, 600);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [hydrated, trips, cache, missing, city.id, reminderTick]);

  // Places added from search have no hours yet; load full details for an open place, the places in the trip form
  // and the active trip, so closing times can be checked.
  const detailed = useRef(new Set<string>());
  useEffect(() => {
    if (!apiUrl) return;
    const wanted = [...(sheet ? [sheet] : []), ...(editor?.stops ?? []).map(stop => stop.id),
      ...(tab === 'Itinerary' ? trip?.stops ?? [] : []).map(stop => stop.id)];
    const batch = [...new Set(wanted)].filter(id => {
      const place = cache[id];
      return place && !place.example && !place.hours && !place.periods && !detailed.current.has(id);
    }).slice(0, 8);
    if (!batch.length) return;
    batch.forEach(id => detailed.current.add(id));
    void Promise.allSettled(batch.map(id => request<Place>('/place/' + encodeURIComponent(id)))).then(results => {
      const loaded = Object.fromEntries(results.flatMap(r => r.status === 'fulfilled' ? [[r.value.id, r.value]] : []));
      if (Object.keys(loaded).length) setCache(old => ({ ...old, ...loaded }));
    });
  }, [sheet, editor?.stops, tab, trip, cache]);

  // Show the traveler's live position when the Map tab opens.
  useEffect(() => { if (tab === 'Map') void locate(true); }, [tab, locate]);
  useEffect(() => {
    if (!centerOnMe.current || loc.state !== 'ready' || !loc.point) return;
    centerOnMe.current = false;
    mapRef.current?.animateToRegion({ ...loc.point, latitudeDelta: 0.02, longitudeDelta: 0.02 }, 500);
  }, [loc]);

  // Offer the active trip's dates as the default lodging search.
  useEffect(() => {
    if (trip?.start && trip.end && trip.start >= todayString() && trip.end > trip.start) {
      setFrom(trip.start); setTo(trip.end);
    }
  }, [trip?.id, trip?.start, trip?.end]);

  function changePicker(value: 'destination' | 'address') {
    setQuery(''); setOptions(undefined); setSearchError(''); setPicker(value);
  }
  function chooseDestination(place: Destination, nextTab: Tab = 'Explore') {
    restoring.current = undefined;
    if (place.id !== city.id) {
      setLivePlaces(undefined); setExploreError(''); setStay(undefined);
      setCity(place); setPlanDay('1');
    }
    setTab(nextTab);
    setPicker(undefined);
  }
  function chooseStay(place: Place) {
    setStay(place); setPicker(undefined);
  }
  /** Loads the next page of places. Skips empty pages (up to 4 requests) so each tap shows something new. */
  async function loadMore() {
    if (!nextPage || loadingMore || !livePlaces) return;
    const run = exploreRun.current;
    setLoadingMore(true); setMoreError('');
    let cursor: PageCursor | null = nextPage;
    let list = livePlaces;
    try {
      for (let tries = 0; cursor && tries < 4; tries++) {
        const result: ExplorePage = await request<ExplorePage>('/explore/page', { point: city.point, category, ...cursor });
        if (run !== exploreRun.current) return;
        const merged = mergePlaces(list, result.places);
        const added = merged.length - list.length;
        list = merged;
        cursor = result.next;
        setCache(old => ({ ...old, ...Object.fromEntries(result.places.map(p => [p.id, p])) }));
        if (added) break;
      }
      setLivePlaces(list); setNextPage(cursor);
    } catch (error) {
      if (run === exploreRun.current) setMoreError((error as Error).message);
    } finally {
      if (run === exploreRun.current) setLoadingMore(false);
    }
  }
  function switchCategory(value: Category) {
    if (value === category) return;
    setLivePlaces(undefined); setExploreError(''); setCategory(value);
  }
  function updateTrip(id: string, change: (trip: Trip) => Trip) {
    setTrips(old => old.map(t => t.id === id ? change(t) : t));
  }
  function blankTrip(): Trip {
    return { id: newId(), name: '', destinationId: city.id, example: city.example ? city : undefined, days: 1, stops: [] };
  }
  function save(place: Place) {
    if (!hydrated) return;
    setCache(old => ({ ...old, [place.id]: place }));
    if (trip) updateTrip(trip.id, t => addStop(t, place, day));
    else {
      const created = addStop(blankTrip(), place, 1);
      setTrips(old => [...old, created]);
      setActiveTripId(created.id);
    }
    setSelected(undefined); setTab('Itinerary');
  }
  /** Saves an event on the day it happens when the trip's dates include it, else on the chosen day. */
  function saveEvent(event: Place) {
    if (!hydrated) return;
    const date = event.event?.date;
    const onDay = (t: Trip) => t.start && date && date >= t.start && (!t.end || date <= t.end) ? dayDiff(t.start, date) + 1 : undefined;
    if (trip) {
      const target = onDay(trip) ?? day;
      updateTrip(trip.id, t => addStop(t, event, target));
      setPlanDay(String(target));
    } else {
      const created = addStop(blankTrip(), event, 1);
      setTrips(old => [...old, created]);
      setActiveTripId(created.id); setPlanDay('1');
    }
    setTab('Itinerary');
  }
  function openTrip(t: Trip) {
    setActiveTripId(t.id); setPlanDay('1');
    const place = destinationOf(t);
    if (place) { chooseDestination(place, 'Itinerary'); return; }
    if (!apiUrl) { setStorageError('Connect live search to reopen this trip.'); return; }
    request<Place>('/place/' + encodeURIComponent(t.destinationId))
      .then(result => { setCache(old => ({ ...old, [result.id]: result })); chooseDestination(result, 'Itinerary'); })
      .catch(() => setStorageError('This trip’s destination could not be loaded. Try again.'));
  }
  function openEditor(t?: Trip) {
    const plan = t?.leaveHome;
    setEditor({ id: t?.id, name: t?.name ?? '', start: t?.start ?? '', end: t?.end ?? '', error: '', stops: t?.stops ?? [],
      query: '', searching: false, searchError: '',
      home: plan ? { ...plan, on: true, custom: true, routing: false, routeError: '' } :
        { on: false, date: t?.start ?? '', time: '', mode: 'Drive', minutes: 0, buffer: 30, custom: false, routing: false, routeError: '' },
      // A new trip starts from the stay chosen in Transport or Dining, if any.
      stay: t ? t.stay : stay && { id: stay.id, example: stay.example ? stay : undefined } });
  }
  function changeHome(change: Partial<HomeDraft>) {
    setEditor(old => old && { ...old, error: '', home: { ...old.home, ...change } });
  }
  function pickHomePlace(field: 'home' | 'to', place: Place) {
    setCache(old => ({ ...old, [place.id]: place }));
    changeHome({ [field]: { id: place.id, example: place.example ? place : undefined }, estimates: undefined, routeError: '' });
  }
  /** Days the trip form can place stops on: the chosen dates, or the trip's current days when undated. */
  function editorDays(e: Editor) {
    if (e.start && e.end && !checkTripDates(e.start, e.end)) return checkDays(e.start, e.end);
    const current = trips.find(t => t.id === e.id);
    return current && !current.start ? tripDays(current) : 1;
  }
  function addDraftStop(place: Place) {
    if (!editor) return;
    setCache(old => ({ ...old, [place.id]: place }));
    const last = editor.stops[editor.stops.length - 1];
    const day = Math.min(last?.day ?? 1, editorDays(editor));
    const draft = addStop({ ...blankTrip(), days: 30, stops: editor.stops }, place, day);
    setEditor({ ...editor, stops: draft.stops, query: '', results: undefined, searchError: '', error: '' });
  }
  function changeDraftStop(id: string, change: Partial<Saved>) {
    if (!editor) return;
    setEditor({ ...editor, error: '', stops: editor.stops.map(stop => stop.id === id ? { ...stop, ...change } : stop) });
  }
  /** Moves a draft stop to another day, placing it last there. */
  function moveDraftStop(id: string, day: number) {
    if (!editor) return;
    const stop = editor.stops.find(item => item.id === id);
    if (!stop || stop.day === day) return;
    setEditor({ ...editor, stops: [...editor.stops.filter(item => item.id !== id), { ...stop, day }] });
  }
  async function saveEditor() {
    if (!editor) return;
    const error = checkTripDates(editor.start, editor.end);
    if (error) { setEditor({ ...editor, error }); return; }
    const timeError = editor.stops.map(stop => checkStopTimes(stop)).find(Boolean);
    if (timeError) { setEditor({ ...editor, error: timeError }); return; }
    const homeError = editor.home.on ? checkLeaveHome(editor.home) : '';
    if (homeError) { setEditor({ ...editor, error: homeError }); return; }
    const { home: homeRef, to, date, time, mode, minutes, buffer } = editor.home;
    const leaveHome: LeaveHome | undefined = editor.home.on && to ?
      { ...(homeRef ? { home: homeRef } : {}), to, date, time, mode, minutes, buffer } : undefined;
    const name = editor.name.trim();
    // Times cleared in the form are dropped rather than saved as ''.
    const stops = editor.stops.map(({ depart, leave, ...stop }): Saved => ({ ...stop, ...(depart ? { depart } : {}), ...(leave ? { leave } : {}) }));
    let saved: Trip;
    if (editor.id) {
      const current = trips.find(t => t.id === editor.id)!;
      const { leaveHome: _old, stay: _oldStay, ...rest } = current;
      saved = withDates({ ...rest, name, stops, ...(leaveHome ? { leaveHome } : {}), ...(editor.stay ? { stay: editor.stay } : {}) }, editor.start, editor.end);
      updateTrip(editor.id, () => saved);
    } else {
      saved = withDates({ ...blankTrip(), name, stops, ...(leaveHome ? { leaveHome } : {}), ...(editor.stay ? { stay: editor.stay } : {}) }, editor.start, editor.end);
      setTrips(old => [...old, saved]);
      setActiveTripId(saved.id);
      setPlanDay('1');
    }
    setEditor(undefined); setTab('Itinerary');
    const timed = saved.stops.some(stop => stop.depart || stop.leave);
    if (timed && saved.start || saved.leaveHome) {
      if (await notificationsAllowed(true)) setReminderTick(n => n + 1);
      else Alert.alert('Reminders are off', 'Allow notifications for Wayfarer in Settings to be reminded when it’s time to head out and to leave each place.', [
        { text: 'Not now', style: 'cancel' }, { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
    }
  }
  function deleteTrip(id: string) {
    Alert.alert('Delete this trip?', 'Its saved stops will be removed from this device.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        setTrips(old => old.filter(t => t.id !== id)); setEditor(undefined); setPlanDay('1');
      } },
    ]);
  }
  function confirmRemoveDay() {
    if (!trip) return;
    const id = trip.id;
    const count = trip.stops.filter(item => item.day === day).length;
    const run = () => { updateTrip(id, t => removeDay(t, day)); setPlanDay(String(Math.max(1, day - 1))); };
    if (!count) { run(); return; }
    Alert.alert('Remove day ' + day + '?', count + (count === 1 ? ' stop' : ' stops') + ' on this day will also be removed.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: run },
    ]);
  }
  async function makeSuggestions() {
    if (!planner || !trip) return;
    if (!planner.interests.length) { setPlanner({ ...planner, error: 'Choose at least one interest.' }); return; }
    setPlanner({ ...planner, loading: true, error: '', suggestions: undefined });
    let candidates: Place[] = [];
    let error = '';
    if (apiUrl) {
      const results = await Promise.allSettled(planner.interests.map(group =>
        request<Place[]>('/explore', { point: city.point, category: group })));
      results.forEach(result => { if (result.status === 'fulfilled') candidates.push(...result.value); });
      const failure = results.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined;
      if (!candidates.length && failure) error = failure.reason?.message || 'Suggestions are unavailable right now.';
      setCache(old => ({ ...old, ...Object.fromEntries(candidates.map(p => [p.id, p])) }));
    } else candidates = planner.interests.flatMap(group => examples(city.id, group));
    const suggestions = error ? [] : suggestPlan(trip, candidates, planner.perDay);
    if (!error && !suggestions.length) error = 'No new places fit. Try more interests or more stops per day.';
    setPlanner(old => old && { ...old, loading: false, error, suggestions: suggestions.length ? suggestions : undefined });
  }
  function acceptSuggestions() {
    if (!trip || !planner?.suggestions) return;
    const chosen = planner.suggestions;
    updateTrip(trip.id, t => applySuggestions(t, chosen));
    setPlanDay(String(chosen[0].day)); setPlanner(undefined);
  }
  function searchLodging(provider: 'Hotels' | 'Airbnb') {
    if (!from || !to || from < todayString() || to <= from || guests < 1 || guests > 16) {
      setLodgingError('Choose a check-in date from today on and a later check-out date.'); return;
    }
    setLodgingError(''); void openInApp(lodgingUrl(provider, cityLabel, from, to, String(guests)));
  }

  const expoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
  const googleOnIos = Platform.OS === 'ios' && !expoGo && Constants.expoConfig?.extra?.iosGoogleMapEnabled;
  const mapEnabled = (Platform.OS === 'ios' && ((!livePlaces && (!stay || stay.example) && city.example) || googleOnIos)) ||
    (Platform.OS === 'android' && (expoGo || Constants.expoConfig?.extra?.androidMapEnabled));
  // Google's terms only allow Places content on a Google map: on iOS that needs the Google Maps SDK key.
  const liveMap = Boolean(googleOnIos) || (Platform.OS === 'android' && Boolean(expoGo || Constants.expoConfig?.extra?.androidMapEnabled));
  const visibleItems = trip ? trip.stops.filter(item => item.day === day) : [];
  // Every stop of the active trip, pinned on the Map tab. Live places only go on a Google map.
  const tripPins = (trip?.stops ?? []).flatMap(stop => {
    const place = placeOfStop(stop);
    return place && (place.example || liveMap) ? [{ stop, place }] : [];
  });
  function fitAllPins() {
    const points = [...places.map(p => p.point), ...tripPins.map(p => p.place.point),
      ...(stay ? [stay.point] : []), ...(loc.state === 'ready' && loc.point ? [loc.point] : [])];
    if (points.length) mapRef.current?.fitToCoordinates(points, { edgePadding: { top: 50, right: 50, bottom: 50, left: 50 }, animated: true });
  }
  function showMyLocation() {
    if (blocked) { openSettings(); return; }
    if (loc.state === 'ready' && loc.point) {
      mapRef.current?.animateToRegion({ ...loc.point, latitudeDelta: 0.02, longitudeDelta: 0.02 }, 500); return;
    }
    centerOnMe.current = true;
    void locate(true);
  }
  // The active day's worked-out times and closing-time checks.
  const daySlots: Slot[] = trip ? planTripDay(trip, day, planHelpers(trip)) : [];
  const demoStay: Place = { id: 'sample-stay', title: 'Sample stay near Toronto Union Station', point: { latitude: 43.644, longitude: -79.391 }, example: true };
  const filters = <>
    <Chips values={categories} selected={category} onSelect={switchCategory} />
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: openNow, disabled: !livePlaces }} disabled={!livePlaces}
      onPress={() => setOpenNow(on => !on)} style={[s.toggle, !livePlaces && s.dim]}>
      <Ionicons name={openNow && livePlaces ? 'checkbox' : 'square-outline'} size={20} color={green} />
      <Text style={s.chipText}>Open now</Text>
      {!livePlaces && <Text style={s.muted}>· needs live hours</Text>}
    </Pressable>
    {!!livePlaces && <Chips values={sorts} selected={sort} onSelect={setSort} />}
  </>;
  const dayPicker = <>
    <Chips values={Array.from({ length: days }, (_, i) => String(i + 1))} selected={String(day)} onSelect={setPlanDay} />
    {!!trip?.start && <Text style={s.note}>{dayLabel(trip, day)}</Text>}
  </>;
  const today = todayString();
  const kind = category === 'Food' ? 'restaurants' : category.toLowerCase();
  const showMore = livePlaces && !loading && <>
    {!!moreError && <Text style={s.error}>{moreError}</Text>}
    {nextPage ? <Action label={loadingMore ? 'Loading…' : 'Show more ' + kind} onPress={() => void loadMore()} secondary /> :
      !!livePlaces.length && <Text style={s.muted}>That’s every {category === 'Food' ? 'restaurant' : 'place'} Google lists within about 6 km of the center of {city.title}.</Text>}
  </>;

  return <SafeAreaView style={s.shell}>
    <StatusBar barStyle="dark-content" />
    <View style={s.top}>
      <View style={s.brandIcon}><Ionicons name="compass" color="#fff" size={23} /></View>
      <Text style={s.brand}>Wayfarer</Text>
      <Pressable accessibilityRole="button" onPress={() => changePicker('destination')} style={s.cityButton}>
        <Ionicons name="location-outline" size={16} color={green} />
        <Text style={s.cityText} numberOfLines={1}>{city.title}</Text>
        <Ionicons name="chevron-down" size={14} color={green} />
      </Pressable>
    </View>
    {diningOpened && <View style={[s.flex, tab !== 'Dining' && s.hidden]}>
      <Dining active={tab === 'Dining'} city={city} stay={stay} onSetStay={() => changePicker('address')}
        liveMap={liveMap} googleProvider={Boolean(googleOnIos)} tripTitle={trip ? tripName(trip) : 'a new trip'}
        dayPicker={dayPicker} day={day} onAddToTrip={save} onOpenSample={setSelected} />
    </View>}
    {transportOpened && <View style={[s.flex, tab !== 'Transport' && s.hidden]}>
      <Transport active={tab === 'Transport'} city={city} stay={stay} onSetStay={() => changePicker('address')}
        liveMap={liveMap} googleProvider={Boolean(googleOnIos)} />
    </View>}
    {eventsOpened && <View style={[s.flex, tab !== 'Events' && s.hidden]}>
      <Events active={tab === 'Events'} city={city} stay={stay} onSetStay={() => changePicker('address')}
        tripStart={trip?.start} tripEnd={trip?.end} tripTitle={trip ? tripName(trip) : 'a new trip'} onAddToTrip={saveEvent} />
    </View>}
    {tab !== 'Dining' && tab !== 'Transport' && tab !== 'Events' && <LazyScrollView style={s.flex} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" key={tab}>
      {tab === 'Explore' && <>
        <HeroCover key={city.id} place={city} style={s.heroImage}>
          <View style={s.hero}>
            <Text style={s.heroRegion}>{city.region || city.address || 'Your destination'}</Text>
            <Text style={s.heroTitle}>{city.title}</Text>
            <Pressable accessibilityRole="button" onPress={() => changePicker('destination')} style={s.heroButton}>
              <Ionicons name="search" size={17} color={green} />
              <Text style={s.chipText}>Find a destination</Text>
            </Pressable>
          </View>
        </HeroCover>
        <Text style={s.heading}>Discover {city.title}</Text>
        {filters}
        {category === 'Food' && <Pressable accessibilityRole="button" onPress={() => setTab('Dining')} style={s.toggle}>
          <Ionicons name="restaurant-outline" size={18} color={green} />
          <Text style={[s.chipText, s.shrink]}>Find restaurants near you, your stay or on the map in Dining</Text>
        </Pressable>}
        {loading && <ActivityIndicator color={green} />}
        {!!exploreError && <View style={s.card}><Text style={s.error}>{exploreError}</Text>
          <Action label="Retry search" onPress={() => setRefresh(n => n + 1)} small /></View>}
        {!livePlaces && !loading && (!apiUrl || !!exploreError) && <Text style={s.muted}>Sample guide · Live ratings and hours require a connected service.</Text>}
        {!!picks.length && <Text style={s.subheading}>Suggested places</Text>}
        {picks.map(place => <PlaceRow key={place.id} place={place} icon={categoryIcons[category]} note={summary(place)}
          detail={reason(place)} onPress={() => setSelected(place)} />)}
        {!loading && !places.length && (!!livePlaces || !apiUrl || !!exploreError) && <Text style={s.muted}>{openNow && allPlaces.length ?
          'Nothing in this category is open right now. Turn off Open now to see everything.' : 'No places found for this category.'}</Text>}
        {!!more.length && <>
          <Text style={s.subheading}>{picks.length ? 'More places' : 'All places'} · {places.length} {kind}</Text>
          {more.map(place => <PlaceRow key={place.id} place={place} icon={categoryIcons[category]} note={summary(place)}
            onPress={() => setSelected(place)} />)}
        </>}
        {showMore}
      </>}
      {tab === 'Map' && <>
        <Text style={s.heading}>Explore the map</Text>
        {filters}
        {mapEnabled ? <View>
          <MapView ref={mapRef} provider={googleOnIos ? PROVIDER_GOOGLE : undefined}
            key={city.id + category} style={s.map} initialRegion={{ ...city.point, latitudeDelta: 0.09, longitudeDelta: 0.09 }}
            showsUserLocation={loc.state === 'ready'} showsMyLocationButton={false} toolbarEnabled={false}
            accessibilityLabel={'Map of ' + city.title}>
            {places.map(place => <Marker key={place.id} coordinate={place.point} title={place.title} onPress={() => setSelected(place)} />)}
            {tripPins.map(({ stop, place }) => <Marker key={'trip-' + stop.id} coordinate={place.point} pinColor="#1f5fa8"
              title={place.title} description={'Day ' + stop.day + ' of your trip'} onPress={() => setSelected(place)} />)}
            {stay && (stay.example || Platform.OS === 'android' || googleOnIos) && <Marker coordinate={stay.point} title="Your stay" pinColor="#ce7b40" />}
          </MapView>
          <View style={s.mapButtons}>
            <Pressable accessibilityRole="button" accessibilityLabel="Show all pins" onPress={fitAllPins} style={s.mapButton}>
              <Ionicons name="scan-outline" size={20} color={green} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Center on my location" onPress={showMyLocation} style={s.mapButton}>
              <Ionicons name={loc.state === 'ready' ? 'locate' : 'locate-outline'} size={20} color={green} />
            </Pressable>
          </View>
        </View> : <Action label={'Open map of ' + city.title} onPress={() => open(mapSearch(cityLabel))} />}
        {mapEnabled && <Text style={s.muted}>Red: {category} · Blue: your trip stops · Orange: your stay{loc.state === 'ready' ? ' · Dot: you' : ''}</Text>}
        {loading && <ActivityIndicator color={green} />}
        {!!exploreError && <Text style={s.error}>{exploreError}</Text>}
        {sortPlaces(places, sort).map(place => <PlaceRow key={place.id} place={place} note={summary(place)} onPress={() => setSelected(place)} />)}
        {showMore}
      </>}
      {tab === 'Itinerary' && <>
        {!hydrated && <ActivityIndicator color={green} />}
        {!!storageError && <Text style={s.error}>{storageError}</Text>}
        {hydrated && !trip && <>
          <Text style={s.heading}>Plan a trip to {city.title}</Text>
          <View style={s.card}>
            <Text style={s.rowTitle}>No trip yet</Text>
            <Text style={s.muted}>Create a trip with your dates, or save a place from Explore to start one.</Text>
            <View style={s.chips}>
              <Action small label="Create trip" onPress={() => openEditor()} />
              <Action small secondary label="Explore places" onPress={() => setTab('Explore')} />
            </View>
          </View>
        </>}
        {hydrated && trip && <>
          <Text style={s.heading}>{tripName(trip)}</Text>
          <View style={s.tripBar}>
            <Ionicons name="calendar-outline" size={17} color={green} />
            <Text style={[s.muted, s.flex]}>{tripDates(trip)}</Text>
            <Action small secondary label="Edit trip" onPress={() => openEditor(trip)} />
          </View>
          {!!trip.stops.length && <Chips values={['By day', 'All places'] as const} selected={listView} onSelect={setListView} />}
          {listView === 'All places' && !!trip.stops.length && <>
            <Text style={s.muted}>Your list of places to visit. Tap one for photos, hours and getting to your next stop.</Text>
            {[...trip.stops].sort((a, b) => a.day - b.day).map(item => {
              const place = item.example ?? cache[item.id];
              const times = [item.depart && 'Head out ' + formatTime(item.depart), item.leave && 'Leave ' + formatTime(item.leave)].filter(Boolean).join(' · ');
              return place ? <PlaceRow key={item.id} place={place} note={dayLabel(trip, item.day) + (times ? ' · ' + times : '')}
                detail={closing(place) === 'Hours unavailable' ? undefined : closing(place)} onPress={() => setSheet(item.id)} /> :
                <Text key={item.id} style={s.muted}>{missing.includes(item.id) || !apiUrl ? 'Place details unavailable' : 'Loading saved place…'}</Text>;
            })}
          </>}
          {listView === 'By day' && <>
          {dayPicker}
          {visibleItems.length > 1 && (planHelpers(trip).start ?
            <Action small secondary label="Order by route from my stay" onPress={() =>
              updateTrip(trip.id, t => orderByRoute(t, day, planHelpers(t).start!, placeOfStop))} /> :
            <Text style={s.muted}>Add where you’re staying in Edit trip to order this day by route.</Text>)}
          {!trip.start && <View style={s.chips}>
            {days < 30 && <Action small secondary label="Add a day" onPress={() => {
              updateTrip(trip.id, addDay); setPlanDay(String(days + 1));
            }} />}
            {days > 1 && <Action small secondary label={'Remove day ' + day} onPress={confirmRemoveDay} />}
          </View>}
          {!visibleItems.length && <View style={s.card}>
            <Text style={s.rowTitle}>{dayLabel(trip, day)} is open</Text>
            <Text style={s.muted}>Pick a place in Explore to add a stop.</Text>
            <Action label="Explore places" onPress={() => setTab('Explore')} small />
          </View>}
          {visibleItems.some(item => missing.includes(item.id)) && <Action small label="Retry place details" onPress={() => setMissing([])} />}
          {visibleItems.map((item, index) => {
            const place = item.example ?? cache[item.id];
            const slot = daySlots.find(x => x.stop.id === item.id);
            return <View style={s.card} key={item.id}>
              {place ? <PlaceRow place={place} note={summary(place)} onPress={() => setSheet(item.id)} /> :
                <Text style={s.muted}>{missing.includes(item.id) || !apiUrl ? 'Place details unavailable' : 'Loading saved place…'}</Text>}
              {(!!item.depart || !!item.leave) && <View style={s.tripBar}>
                <Ionicons name="alarm-outline" size={16} color={green} />
                <Text style={[s.note, s.flex]}>{[item.depart && 'Head out ' + formatTime(item.depart),
                  item.leave && 'Leave ' + formatTime(item.leave)].filter(Boolean).join('  ·  ')}
                  {!trip.start ? '  ·  add trip dates for reminders' : ''}</Text>
              </View>}
              {slot && <PlanNote slot={slot} weekday={weekdayOf(trip, day)}
                fits={slot.problem ? dayThatFits(trip, item.id, planHelpers(trip)) : undefined}
                onMove={d => { updateTrip(trip.id, t => moveStopToDay(t, item.id, d)); setPlanDay(String(d)); }} />}
              {place && stillNeedsTicket(item, place) && <TicketNote onOpen={() => setSheet(item.id)} />}
              <View style={s.chips}>
                {!!index && <Action small secondary label="Move up" onPress={() => updateTrip(trip.id, t => reorderStop(t, item.id, -1))} />}
                {index + 1 < visibleItems.length && <Action small secondary label="Move down" onPress={() => updateTrip(trip.id, t => reorderStop(t, item.id, 1))} />}
                {day > 1 && <Action small secondary label={'To day ' + (day - 1)} onPress={() => updateTrip(trip.id, t => moveStopToDay(t, item.id, day - 1))} />}
                {day < days && <Action small secondary label={'To day ' + (day + 1)} onPress={() => updateTrip(trip.id, t => moveStopToDay(t, item.id, day + 1))} />}
                <Action small secondary label={item.depart || item.leave ? 'Change times' : 'Set times'} onPress={() => openEditor(trip)} />
                <Action small secondary label="Remove" onPress={() => updateTrip(trip.id, t => removeStop(t, item.id))} />
              </View>
            </View>;
          })}
          </>}
          <View style={s.chips}>
            <Action small label="Suggest a plan" onPress={() => setPlanner({ interests: [category], perDay: 3, loading: false, error: '' })} />
            <Action small secondary label="New trip" onPress={() => openEditor()} />
          </View>
        </>}
        {hydrated && trips.length > (trip ? 1 : 0) && <>
          <Text style={s.subheading}>Your trips</Text>
          {trips.filter(t => t.id !== trip?.id).map(t => <TripRow key={t.id} title={tripName(t)} place={destinationOf(t)}
            details={[destinationOf(t)?.title, tripDates(t)].filter(Boolean).join(' · ')} stops={t.stops.length} onPress={() => openTrip(t)} />)}
        </>}
        {hydrated && <Text style={s.muted}>Your trips are saved on this device.</Text>}
      </>}
      {tab === 'Stays' && <>
        <Text style={s.heading}>Find a stay</Text>
        <Text style={s.muted}>Search hotels and vacation rentals in {city.title} for your dates.</Text>
        <View style={s.card}>
          <DateField label="Check-in" value={from} min={today} onChange={value => {
            setFrom(value); if (value && to && to <= value) setTo('');
          }} />
          <DateField label="Check-out" value={to} min={addDays(from || today, 1)} onChange={setTo} />
          <Stepper label="Adults" value={guests} min={1} max={16} onChange={setGuests} />
          {!!lodgingError && <Text style={s.error}>{lodgingError}</Text>}
          <Action label="View available hotels on Booking.com" onPress={() => searchLodging('Hotels')} />
          <Action label="View available stays on Airbnb" onPress={() => searchLodging('Airbnb')} />
        </View>
        <Text style={s.muted}>Availability, prices, and reservations are shown on the provider’s site.</Text>
      </>}
      {liveVisible && <Text style={s.attribution}>Google Maps</Text>}
    </LazyScrollView>}
    <View style={s.nav}>
      {tabs.map(([label, icon]) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === label }}
        key={label} onPress={() => setTab(label)} style={s.navItem}>
        <View style={[s.navIcon, tab === label && s.navActive]}><Ionicons name={icon} size={22} color={tab === label ? green : '#576b63'} /></View>
        <Text style={[s.navLabel, tab === label && s.navLabelOn]} numberOfLines={1}>{label}</Text>
      </Pressable>)}
    </View>

    <Modal visible={Boolean(picker)} animationType="slide" onRequestClose={() => setPicker(undefined)}>
      <ModalScreen>
        <LazyScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
          <View style={s.modalHeader}><Text style={s.heading}>{picker === 'address' ? 'Set your stay or starting point' : 'Choose a destination'}</Text>
            <Action small label="Close" onPress={() => setPicker(undefined)} /></View>
          <Field value={query} change={value => { setOptions(undefined); setSearchError(''); setQuery(value); }}
            placeholder={picker === 'address' ? 'Hotel, Airbnb address, airport or full address' : 'Search for a city'} />
          {searching && <ActivityIndicator color={green} />}
          {!!searchError && <Text style={s.error}>{searchError}</Text>}
          {options?.length === 0 && <Text style={s.muted}>No matches found. Try a more specific search.</Text>}
          {options?.map(place => <PlaceRow key={place.id} place={place}
            onPress={() => picker === 'address' ? chooseStay(place) : chooseDestination(place)} />)}
          {picker === 'destination' && <>
            <Text style={s.subheading}>{apiUrl ? 'Featured destinations' : 'Sample destinations'}</Text>
            {destinations.filter(p => apiUrl || p.title.toLowerCase().includes(query.toLowerCase().trim()))
              .map(place => <PlaceRow place={place} key={place.id} note={place.region} onPress={() => chooseDestination(place)} />)}
            {!apiUrl && <Text style={s.muted}>Connect live search to look up more cities.</Text>}
          </>}
          {!apiUrl && picker === 'address' && <>
            <Text style={s.muted}>Connect live search to find transportation around a specific address.</Text>
            {!!query.trim() && <Action label="Find this address in Maps" onPress={() => open(mapSearch(query.trim() + ', ' + cityLabel))} />}
            {city.id === 'toronto' && <PlaceRow place={demoStay} photo={false} onPress={() => chooseStay(demoStay)} />}
          </>}
          {(!!options?.length || (picker === 'destination' && !!apiUrl)) && <Text style={s.attribution}>Google Maps</Text>}
        </LazyScrollView>
      </ModalScreen>
    </Modal>
    <Modal visible={Boolean(selected)} animationType="slide"
      onRequestClose={() => viewer !== undefined ? setViewer(undefined) : setSelected(undefined)}>
      <ModalScreen>
        {selected && <ScrollView contentContainerStyle={s.content}>
          <View style={s.modalHeader}><Text style={s.detailTitle}>{selected.title}</Text>
            <Action label="Close" small onPress={() => setSelected(undefined)} /></View>
          <Gallery place={selected} onOpen={setViewer} />
          <Text style={s.note}>{summary(selected)}</Text>
          {!!reason(selected) && <Text style={s.why}>{reason(selected)}</Text>}
          {!!selected.address && <Text style={s.muted}>{selected.address}</Text>}
          <Action label={stay ? 'Directions from your stay' : 'Open in Google Maps'} onPress={() => open(mapPlace(selected, stay?.point))} />
          {!!selected.website && <Action small label="Visit website" onPress={() => open(selected.website!)} />}
          {!!selected.hours?.length && <View style={s.card}>
            <Text style={s.subheading}>Regular hours</Text>
            {selected.hours.map((hours, i) => <Text style={s.muted} key={i}>{hours}</Text>)}
          </View>}
          <View style={s.card}>
            <Text style={s.subheading}>Add to {trip ? tripName(trip) : 'a new trip'}</Text>
            {dayPicker}
            <Action label={'Save to day ' + day} onPress={() => save(selected)} />
          </View>
          {(!selected.example || !!apiUrl) && <Text style={s.attribution}>Google Maps</Text>}
        </ScrollView>}
      </ModalScreen>
      {selected && viewer !== undefined && <PhotoViewer place={selected} start={viewer} onClose={() => setViewer(undefined)} />}
    </Modal>
    <Modal visible={Boolean(planner)} animationType="slide" onRequestClose={() => setPlanner(undefined)}>
      <ModalScreen>
        {planner && trip && <ScrollView contentContainerStyle={s.content}>
          <View style={s.modalHeader}><Text style={s.heading}>Suggest a plan</Text>
            <Action small label="Close" onPress={() => setPlanner(undefined)} /></View>
          {!planner.suggestions ? <>
            <Text style={s.muted}>Wayfarer fills the open spots in {tripName(trip)} with well-rated places, grouping nearby ones on the same day.
              Your current stops stay where they are.</Text>
            <Text style={s.subheading}>Interests</Text>
            <MultiChips values={categories} selected={planner.interests} onChange={interests => setPlanner({ ...planner, interests, error: '' })} />
            <Stepper label="Stops per day" value={planner.perDay} min={1} max={6} onChange={perDay => setPlanner({ ...planner, perDay })} />
            {!apiUrl && <Text style={s.muted}>Using the sample guide. Connect live search for full suggestions with ratings and hours.</Text>}
            {!!trip.start && !!apiUrl && <Text style={s.muted}>Places regularly closed on a day are scheduled on another day.</Text>}
            {!!planner.error && <Text style={s.error}>{planner.error}</Text>}
            {planner.loading ? <ActivityIndicator color={green} /> : <Action label="Make suggestions" onPress={() => void makeSuggestions()} />}
          </> : <>
            <Text style={s.muted}>Review the suggestions. Nothing is added until you confirm.</Text>
            {Array.from(new Set(planner.suggestions.map(item => item.day))).map(d => <View key={d} style={s.card}>
              <Text style={s.subheading}>{dayLabel(trip, d)}</Text>
              {planner.suggestions!.filter(item => item.day === d).map(({ place }) =>
                <View key={place.id}><Text style={s.rowTitle}>{place.title}</Text>
                  <Text style={s.note}>{summary(place)}</Text>
                  {!!reason(place) && <Text style={s.why}>{reason(place)}</Text>}
                </View>)}
            </View>)}
            <Action label={'Add ' + planner.suggestions.length + (planner.suggestions.length === 1 ? ' stop' : ' stops')} onPress={acceptSuggestions} />
            <Action secondary label="Change options" onPress={() => setPlanner({ ...planner, suggestions: undefined })} />
            {!!apiUrl && <Text style={s.attribution}>Google Maps</Text>}
          </>}
        </ScrollView>}
      </ModalScreen>
    </Modal>
    <Modal visible={Boolean(sheet && trip?.stops.some(item => item.id === sheet))} animationType="slide" onRequestClose={() => setSheet(undefined)}>
      <ModalScreen>
        {(() => {
          const stop = trip?.stops.find(item => item.id === sheet);
          if (!trip || !stop) return null;
          const sameDay = trip.stops.filter(item => item.day === stop.day);
          const next = sameDay[sameDay.indexOf(stop) + 1];
          return <StopSheet trip={trip} stop={stop} place={stop.example ?? cache[stop.id]} next={next}
            nextPlace={next && (next.example ?? cache[next.id])} offset={tripOffset(trip)} summary={summary}
            onUpdate={change => updateTrip(trip.id, change)} onClose={() => setSheet(undefined)} />;
        })()}
      </ModalScreen>
    </Modal>
    <Modal visible={Boolean(editor)} animationType="slide" onRequestClose={() => setEditor(undefined)}>
      <ModalScreen>
        {editor && <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
          <View style={s.modalHeader}><Text style={s.heading}>{editor.id ? 'Edit trip' : 'New trip to ' + city.title}</Text>
            <Action small label="Close" onPress={() => setEditor(undefined)} /></View>
          <Field label="Trip name (optional)" placeholder={'Trip to ' + city.title} maxLength={60} value={editor.name}
            change={name => setEditor({ ...editor, name })} />
          <DateField label="Start date" value={editor.start}
            onChange={start => setEditor({ ...editor, start, end: editor.end && start && editor.end < start ? '' : editor.end, error: '' })} />
          <DateField label="End date" value={editor.end} min={editor.start || undefined}
            max={editor.start ? addDays(editor.start, 29) : undefined} onChange={end => setEditor({ ...editor, end, error: '' })} />
          <Text style={s.muted}>Dates are optional. Without them, add days as you plan. Trips can be up to 30 days.</Text>
          {!!editor.id && trip?.id === editor.id && !!editor.start && !!editor.end &&
            trip.stops.some(item => item.day > checkDays(editor.start, editor.end)) &&
            <Text style={s.note}>Stops on days past the new end date will move to the last day.</Text>}
          <Text style={s.subheading}>Leaving home</Text>
          <Pressable accessibilityRole="switch" accessibilityState={{ checked: editor.home.on }}
            onPress={() => changeHome({ on: !editor.home.on, date: editor.home.date || editor.start })} style={s.toggle}>
            <Ionicons name={editor.home.on ? 'checkbox' : 'square-outline'} size={22} color={green} />
            <Text style={[s.chipText, s.shrink]}>Remind me when to leave home so I get there on time</Text>
          </Pressable>
          {editor.home.on && (() => {
            const h = editor.home;
            const homePlace = h.home && (h.home.example ?? cache[h.home.id]);
            const toPlace = h.to && (h.to.example ?? cache[h.to.id]);
            const tripPlaces = editor.stops.map(stop => stop.example ?? cache[stop.id]).filter((p): p is Place => Boolean(p));
            const estimate = h.estimates?.[h.mode];
            const ready = !checkLeaveHome(h);
            const at = ready ? leaveHomeAt(h as LeaveHome) : undefined;
            return <View style={s.card}>
              {h.home ? <>
                <Text style={s.label}>Your home</Text>
                {homePlace ? <PlaceRow place={homePlace} photo={false} /> : <Text style={s.muted}>Saved address</Text>}
                <Action small secondary label="Change home" onPress={() => changeHome({ home: undefined, estimates: undefined })} />
              </> : <PlaceSearch label="Your home" placeholder="Home address" onPick={place => pickHomePlace('home', place)} />}
              {!apiUrl && <Text style={s.muted}>Connect live search to look up addresses and travel times. You can still set the travel time yourself.</Text>}
              {h.to ? <>
                <Text style={s.label}>Going to</Text>
                {toPlace ? <PlaceRow place={toPlace} photo={false} /> : <Text style={s.muted}>Saved place</Text>}
                <Action small secondary label="Change" onPress={() => changeHome({ to: undefined, estimates: undefined })} />
              </> : <PlaceSearch label="Going to" placeholder="Airport, station or first place" suggestions={tripPlaces}
                onPick={place => pickHomePlace('to', place)} />}
              <DateField label="Be there on" value={h.date} min={todayString()} onChange={date => changeHome({ date })} />
              <TimeField label="Be there by" value={h.time} onChange={time => changeHome({ time })} />
              <Text style={s.label}>How you’re getting there</Text>
              <Chips values={homeModes.map(m => modeLabels[m])} selected={modeLabels[h.mode]} onSelect={label => {
                const mode = homeModes.find(m => modeLabels[m] === label)!;
                changeHome({ mode, ...(h.estimates?.[mode] ? { minutes: h.estimates[mode], custom: false } : {}) });
              }} />
              <Text style={s.label}>Arrive</Text>
              <Chips values={buffers.map(([label]) => label)} selected={buffers.find(([, m]) => m === h.buffer)?.[0] ?? 'On time'}
                onSelect={label => changeHome({ buffer: buffers.find(([l]) => l === label)![1] })} />
              <View style={s.field}>
                <Text style={s.label}>Travel time</Text>
                <View style={s.stepper}>
                  <Pressable accessibilityRole="button" accessibilityLabel="5 minutes less" disabled={h.minutes <= 5}
                    onPress={() => changeHome({ minutes: Math.max(5, h.minutes - 5), custom: true })} style={[s.stepButton, h.minutes <= 5 && s.dim]}>
                    <Ionicons name="remove" size={20} color={green} /></Pressable>
                  <Text style={s.stepValue} accessibilityLiveRegion="polite">{h.minutes ? h.minutes + ' min' : '—'}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="5 minutes more"
                    onPress={() => changeHome({ minutes: Math.min(24 * 60, (h.minutes || 0) + 5), custom: true })} style={s.stepButton}>
                    <Ionicons name="add" size={20} color={green} /></Pressable>
                </View>
                {h.routing && <ActivityIndicator color={green} />}
                {!!h.routeError && <Text style={s.error}>{h.routeError} Set the travel time yourself.</Text>}
                {estimate !== undefined && <Text style={s.muted}>Google estimates {estimate} min {modeLabels[h.mode].toLowerCase()}.
                  {h.minutes !== estimate ? ' You changed it to ' + h.minutes + ' min.' : ''}</Text>}
                {!!h.estimates && estimate === undefined && <Text style={s.muted}>Google has no {modeLabels[h.mode].toLowerCase()} route for this trip. Set the travel time yourself.</Text>}
              </View>
              {at !== undefined && (at > Date.now() ?
                <Text style={s.note}>You’ll be reminded to leave home at {formatTime(new Date(at).toTimeString().slice(0, 5))} on {formatDate(todayString(new Date(at)))}.</Text> :
                <Text style={s.error}>That leave time has already passed. Choose a later time.</Text>)}
            </View>;
          })()}
          <Text style={s.subheading}>Where you’re staying</Text>
          {editor.stay ? <>
            {placeOfStop(editor.stay) ? <PlaceRow place={placeOfStop(editor.stay)!} photo={false} /> : <Text style={s.muted}>Saved place</Text>}
            <Action small secondary label="Change" onPress={() => setEditor({ ...editor, stay: undefined })} />
          </> : <PlaceSearch label="Hotel, Airbnb or address" placeholder={apiUrl ? 'Search in ' + city.title : 'Connect live search to look up your stay'}
            near={cityLabel} onPick={place => { setCache(old => ({ ...old, [place.id]: place }));
              setEditor({ ...editor, stay: { id: place.id, example: place.example ? place : undefined } }); }} />}
          <Text style={s.muted}>Each day’s route starts here.</Text>
          <Text style={s.subheading}>Places to visit</Text>
          <Text style={s.muted}>Add the places you want to see. Set when to head out to each one and when to leave for the next,
            and Wayfarer will remind you at each time{editor.start ? '' : ' once the trip has dates'}.</Text>
          {(() => {
            const count = editorDays(editor);
            // Sorting is stable, so stops keep their order within each day.
            const visible = [...editor.stops].sort((a, b) => a.day - b.day);
            const dated = editor.start && editor.end && !checkTripDates(editor.start, editor.end);
            const draft: Trip = { ...blankTrip(), days: count, stops: editor.stops, stay: editor.stay,
              ...(dated ? { start: editor.start, end: editor.end } : {}) };
            const helpers = planHelpers(draft);
            const slots = Array.from({ length: count }, (_, i) => planTripDay(draft, i + 1, helpers)).flat();
            const start = helpers.start;
            return <>
            {editor.stops.length > 1 && (start ?
              <Action small secondary label="Order each day by route from my stay" onPress={() => setEditor({ ...editor,
                stops: Array.from({ length: count }, (_, i) => i + 1).reduce((t, d) => orderByRoute(t, d, start, placeOfStop), draft).stops })} /> :
              <Text style={s.muted}>Add where you’re staying to order each day by route.</Text>)}
            {visible.map(stop => {
              const slot = slots.find(x => x.stop.id === stop.id);
              const place = stop.example ?? cache[stop.id];
              const sameDay = visible.filter(item => item.day === stop.day);
              const next = sameDay[sameDay.indexOf(stop) + 1];
              const nextName = next && (next.example ?? cache[next.id])?.title;
              const problem = checkStopTimes(stop);
              return <View key={stop.id} style={s.card}>
                <View style={s.tripBar}>
                  <View style={s.flex}>{place ? <PlaceRow place={place} note={summary(place)} /> :
                    <Text style={s.rowTitle}>Saved place</Text>}</View>
                  <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + (place?.title ?? 'place')}
                    onPress={() => setEditor({ ...editor, stops: editor.stops.filter(item => item.id !== stop.id) })}>
                    <Ionicons name="close-circle-outline" size={24} color="#61736c" />
                  </Pressable>
                </View>
                {count > 1 && <Chips values={Array.from({ length: count }, (_, i) => 'Day ' + (i + 1))} selected={'Day ' + Math.min(stop.day, count)}
                  onSelect={value => moveDraftStop(stop.id, Number(value.slice(4)))} />}
                <TimeField label="Best time to head out" value={stop.depart ?? ''} onChange={depart => changeDraftStop(stop.id, { depart })}
                  placeholder={slot?.headOut !== undefined && !stop.depart ? 'About ' + clockText(slot.headOut) : undefined} />
                <Text style={s.label}>Time to spend</Text>
                <Chips values={['Not set', ...SPEND_OPTIONS.map(spendText)]} selected={stop.spend ? spendText(stop.spend) : 'Not set'}
                  onSelect={value => changeDraftStop(stop.id, { spend: SPEND_OPTIONS.find(m => spendText(m) === value) })} />
                <TimeField label={nextName ? 'Time to leave for ' + nextName : 'Time to leave for the next destination'}
                  value={stop.leave ?? ''} onChange={leave => changeDraftStop(stop.id, { leave })}
                  placeholder={slot?.leave !== undefined && !stop.leave ? 'About ' + clockText(slot.leave) : undefined} />
                {!!problem && <Text style={s.error}>{problem}</Text>}
                {slot && <PlanNote slot={slot} weekday={weekdayOf(draft, stop.day)}
                  fits={slot.problem ? dayThatFits(draft, stop.id, helpers) : undefined} onMove={d => moveDraftStop(stop.id, d)} />}
                {place && stillNeedsTicket(stop, place) && <TicketNote />}
              </View>;
            })}
            </>;
          })()}
          <Field label="Add a place" placeholder={apiUrl ? 'Search places in ' + city.title : 'Filter sample places'} value={editor.query}
            change={query => setEditor({ ...editor, query, results: undefined, searchError: '', searching: false })} />
          {editor.searching && <ActivityIndicator color={green} />}
          {!!editor.searchError && <Text style={s.error}>{editor.searchError}</Text>}
          {(() => {
            const taken = new Set(editor.stops.map(stop => stop.id));
            const q = editor.query.trim().toLowerCase();
            const options = apiUrl ? (q.length >= 3 ? editor.results ?? [] : recommended(livePlaces ?? []).slice(0, 5)) :
              categories.flatMap(c => examples(city.id, c)).filter(p => !q || p.title.toLowerCase().includes(q));
            const shown = options.filter(p => !taken.has(p.id));
            return <>
              {apiUrl && q.length >= 3 && editor.results?.length === 0 && <Text style={s.muted}>No matches found. Try a more specific search.</Text>}
              {!!shown.length && <Text style={s.label}>{q ? 'Matches' : apiUrl ? 'Suggested places' : 'Sample places'}</Text>}
              {shown.map(place => <Pressable key={place.id} accessibilityRole="button" accessibilityLabel={'Add ' + place.title}
                onPress={() => addDraftStop(place)} style={s.row}>
                <View style={s.rowIcon}><Ionicons name="add" size={20} color={green} /></View>
                <View style={s.flex}><Text style={s.rowTitle}>{place.title}</Text>
                  {!!place.address && <Text style={s.muted} numberOfLines={1}>{place.address}</Text>}</View>
              </Pressable>)}
              {apiUrl && shown.some(p => !p.example) && <Text style={s.attribution}>Google Maps</Text>}
            </>;
          })()}
          {!!editor.error && <Text style={s.error}>{editor.error}</Text>}
          <Action label={editor.id ? 'Save changes' : 'Create trip'} onPress={() => void saveEditor()} />
          {!!editor.id && <Action secondary label="Delete trip" onPress={() => deleteTrip(editor.id!)} />}
        </ScrollView>}
      </ModalScreen>
    </Modal>
  </SafeAreaView>;
}
const checkDays = (start: string, end: string) => checkTripDates(start, end) ? Infinity :
  tripDays({ id: '', name: '', destinationId: '', days: 1, stops: [], start, end });
export default function App() {
  return <SafeAreaProvider><TravelApp /></SafeAreaProvider>;
}
const s = StyleSheet.create({
  shell: { flex: 1, backgroundColor: '#f6f6ef' }, flex: { flex: 1 }, hidden: { display: 'none' }, shrink: { flexShrink: 1 }, field: { gap: 5 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 18, minHeight: 64, borderBottomWidth: 1, borderColor: '#e6ebe0' },
  brandIcon: { borderRadius: 13, width: 39, height: 39, backgroundColor: green, alignItems: 'center', justifyContent: 'center' },
  brand: { color: green, fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontWeight: '700', fontSize: 24, flex: 1 },
  cityButton: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '46%', borderRadius: 22, backgroundColor: '#e7eee2', paddingHorizontal: 10, paddingVertical: 9 },
  cityText: { color: green, fontWeight: '700', flexShrink: 1 },
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 18, paddingBottom: 28, gap: 12 },
  heroImage: { borderRadius: 24, overflow: 'hidden', backgroundColor: '#225644' },
  hero: { minHeight: 226, padding: 22, justifyContent: 'flex-end', alignItems: 'flex-start', gap: 8, backgroundColor: 'rgba(6,35,28,0.40)' },
  heroRegion: { color: '#f3e0a8', fontWeight: '700', fontSize: 14 },
  heroTitle: { color: '#fffaf0', fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontWeight: '700', fontSize: 44, lineHeight: 51 },
  heroButton: { backgroundColor: '#f7e8b8', flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 13, paddingVertical: 10, borderRadius: 22 },
  heading: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 27, color: green, fontWeight: '700', flexShrink: 1 },
  detailTitle: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 33, color: green, fontWeight: '700', flexShrink: 1 },
  subheading: { fontSize: 18, color: green, fontWeight: '800', marginTop: 4 },
  muted: { color: '#526660', fontSize: 14, lineHeight: 20 }, error: { color: '#a33535', fontSize: 14, lineHeight: 20 },
  note: { color: '#45633d', fontSize: 13, fontWeight: '700', marginTop: 2 },
  why: { color: '#7a5a1f', fontSize: 13, fontWeight: '600', marginTop: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, alignItems: 'center' },
  chip: { borderRadius: 24, backgroundColor: '#e7eee2', paddingHorizontal: 12, paddingVertical: 9, minHeight: 39, justifyContent: 'center' },
  chipOn: { backgroundColor: green }, chipText: { fontSize: 13, fontWeight: '700', color: green },
  chipTextOn: { fontSize: 13, fontWeight: '700', color: '#fff' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#fff', borderRadius: 16, padding: 12, borderWidth: 1, borderColor: '#e7ebe3' },
  thumb: { width: 68, height: 68, borderRadius: 14, overflow: 'hidden', backgroundColor: '#ecf0e6' },
  rowIcon: { width: 43, height: 43, backgroundColor: '#ecf0e6', borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  rowTitle: { color: '#193a32', fontSize: 16, fontWeight: '800' },
  card: { gap: 10, padding: 14, backgroundColor: '#fff', borderRadius: 17, borderWidth: 1, borderColor: '#e7ebe3' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 40 },
  tripBar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  warning: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 12, backgroundColor: '#fbeeee' },
  action: { paddingVertical: 12, paddingHorizontal: 14, minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: green, borderRadius: 13 },
  small: { alignSelf: 'flex-start', paddingHorizontal: 12 }, actionText: { color: '#fff', fontWeight: '700', textAlign: 'center' },
  secondary: { backgroundColor: '#e7eee2' }, secondaryText: { color: green, fontWeight: '700', textAlign: 'center' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  stepValue: { minWidth: 28, textAlign: 'center', color: '#193a32', fontSize: 18, fontWeight: '800' }, dim: { opacity: 0.35 },
  map: { height: 330, width: '100%', borderRadius: 18 },
  mapButtons: { position: 'absolute', right: 10, top: 10, gap: 8 },
  mapButton: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 3 }, attribution: { color: '#5a6965', fontSize: 12, fontWeight: '700', alignSelf: 'flex-end' },
  nav: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderColor: '#e7ebe3', paddingVertical: 8 },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  navIcon: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 }, navActive: { backgroundColor: '#e4eddd' },
  navLabel: { fontSize: 10.5, color: '#576b63', fontWeight: '600' }, navLabelOn: { color: green, fontWeight: '800' },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  label: { color: green, fontWeight: '700' }, input: { minHeight: 46, borderWidth: 1, borderColor: '#cedbd0', backgroundColor: '#fff', color: '#193a32', borderRadius: 12, paddingHorizontal: 12, fontSize: 16 },
});
