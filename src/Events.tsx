/**
 * Events: concerts, comedy, theater and musicals, arts, sports and family shows near the traveler's stay
 * (or the city center) on the trip's dates. Listings come live from Ticketmaster through the Wayfarer API;
 * tickets are bought on the provider's page. Events can be added to the trip on the day they happen.
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { addDays, apiUrl, Destination, distance, formatDate, Place, Point, request, todayString } from './travel';
import { formatMiles } from './restaurants';
import { LazyScrollView } from './photos';
import { Button, Chip, ChipRow } from './Dining';
import { openInApp } from './browser';

type Icon = keyof typeof Ionicons.glyphMap;
export type EventKind = 'All' | 'Concerts' | 'Comedy' | 'Theater & musicals' | 'Arts' | 'Sports' | 'Family';
const KINDS: [EventKind, Icon][] = [
  ['All', 'sparkles-outline'], ['Concerts', 'musical-notes-outline'], ['Comedy', 'happy-outline'],
  ['Theater & musicals', 'film-outline'], ['Arts', 'color-palette-outline'], ['Sports', 'football-outline'], ['Family', 'people-outline'],
];
// Search radius in km, labeled in miles.
const RADII: [string, number][] = [['3 mi', 5], ['6 mi', 10], ['15 mi', 25], ['30 mi', 50]];
type When = 'Trip' | 'Week' | 'Month' | 'Any';
type Page = { events: Place[]; total: number; next: number | null };

export type EventsProps = {
  active: boolean; city: Destination; stay?: Place;
  /** The current trip's dates, when it has them. */
  tripStart?: string; tripEnd?: string; tripTitle: string;
  onSetStay: () => void;
  /** Saves the event on the trip, on the day it happens when the trip has dates. */
  onAddToTrip: (event: Place) => void;
};

const green = '#123b34';
/** "19:30:00" → "7:30 PM" in the traveler's format. */
function clockTime(time?: string) {
  const match = time && /^(\d{2}):(\d{2})/.exec(time);
  if (!match) return '';
  return new Date(Date.UTC(2000, 0, 1, Number(match[1]), Number(match[2])))
    .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}
function priceText(price?: { min: number; max?: number; currency?: string }) {
  if (!price) return '';
  const format = (n: number) => {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: price.currency || 'USD', maximumFractionDigits: 0 }).format(n); }
    catch { return '$' + Math.round(n); }
  };
  return price.max && price.max > price.min ? format(price.min) + ' – ' + format(price.max) : 'From ' + format(price.min);
}
const statusText: Record<string, string> = { cancelled: 'Cancelled', postponed: 'Postponed', rescheduled: 'Rescheduled', offsale: 'Off sale' };
/** An event's day, local start time and status for one-line summaries, e.g. "Sat, Dec 12 · 8:00 PM · Postponed". */
export function eventWhen(e: Place) {
  const info = e.event;
  if (!info) return '';
  const status = info.status && statusText[info.status];
  return [info.date ? formatDate(info.date) : 'Date to be announced', clockTime(info.time) || 'Time to be announced', status]
    .filter(Boolean).join('  ·  ');
}

export function Events({ active, city, stay, tripStart, tripEnd, tripTitle, onSetStay, onAddToTrip }: EventsProps) {
  const today = todayString();
  const tripUsable = Boolean(tripStart && tripEnd && tripEnd >= today);
  const [kind, setKind] = useState<EventKind>('All');
  const [radius, setRadius] = useState(25);
  const [when, setWhen] = useState<When>(tripUsable ? 'Trip' : 'Month');
  const [nearStay, setNearStay] = useState(true);
  const [list, setList] = useState<Place[]>();
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const run = useRef(0);

  // A trip with dates appearing (or ending) switches the default.
  useEffect(() => { setWhen(old => tripUsable ? (old === 'Month' ? 'Trip' : old) : (old === 'Trip' ? 'Month' : old)); }, [tripUsable]);

  const useStay = Boolean(stay && nearStay);
  const origin: Point = useStay && stay ? stay.point : city.point;
  const originLabel = useStay && stay ? stay.title : 'the center of ' + city.title;
  const range = when === 'Trip' && tripUsable ? { from: tripStart! < today ? today : tripStart!, to: tripEnd! } :
    when === 'Week' ? { from: today, to: addDays(today, 6) } :
    when === 'Month' ? { from: today, to: addDays(today, 29) } : { from: today, to: undefined };
  const searchKey = [city.id, origin.latitude, origin.longitude, kind, radius, range.from, range.to, retry].join('|');
  const [seenKey, setSeenKey] = useState('');

  useEffect(() => {
    // Search when the tab is open; keep results when switching away and back.
    if (!active || !apiUrl || searchKey === seenKey) return;
    const controller = new AbortController();
    const id = ++run.current;
    setSeenKey(searchKey); setLoading(true); setError(''); setList(undefined); setNext(null); setLoadingMore(false);
    request<Page>('/events', { point: origin, kind, radius, ...range }, controller.signal)
      .then(page => { if (id === run.current) { setList(page.events); setTotal(page.total); setNext(page.next); } })
      .catch(err => {
        if (id !== run.current) return;
        // Leaving the tab mid-search cancels it; search again on return.
        setSeenKey('');
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => { if (id === run.current) setLoading(false); });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, searchKey]);

  async function loadMore() {
    if (next === null || loadingMore || !list) return;
    const id = run.current;
    setLoadingMore(true); setError('');
    try {
      const page = await request<Page>('/events', { point: origin, kind, radius, ...range, page: next });
      if (id !== run.current) return;
      const seen = new Set(list.map(e => e.id));
      setList([...list, ...page.events.filter(e => !seen.has(e.id))]); setNext(page.next);
    } catch (err) {
      if (id === run.current) setError((err as Error).message);
    } finally {
      if (id === run.current) setLoadingMore(false);
    }
  }

  // Group by the event's local date.
  const groups: [string, Place[]][] = [];
  for (const e of list ?? []) {
    const date = e.event?.date ?? '';
    const last = groups[groups.length - 1];
    if (last && last[0] === date) last[1].push(e); else groups.push([date, [e]]);
  }
  const rangeText = range.to ? (range.from === range.to ? formatDate(range.from) :
    formatDate(range.from, { month: 'short', day: 'numeric' }) + ' – ' + formatDate(range.to, { month: 'short', day: 'numeric' })) : 'from today on';

  return <LazyScrollView style={s.flex} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
    <Text style={s.heading}>Events in {city.title}</Text>
    <Text style={s.muted}>Concerts, comedy, theater, arts and games near {originLabel}, {rangeText}.</Text>

    <ChipRow>{KINDS.map(([label, icon]) => <Chip key={label} label={label} icon={icon} on={kind === label} onPress={() => setKind(label)} />)}</ChipRow>
    <ChipRow>
      {tripUsable && <Chip label="Trip dates" icon="calendar-outline" on={when === 'Trip'} onPress={() => setWhen('Trip')} />}
      <Chip label="Next 7 days" on={when === 'Week'} onPress={() => setWhen('Week')} />
      <Chip label="Next 30 days" on={when === 'Month'} onPress={() => setWhen('Month')} />
      <Chip label="Any time" on={when === 'Any'} onPress={() => setWhen('Any')} />
    </ChipRow>
    <ChipRow>
      {stay ? <>
        <Chip label="Near my stay" icon="bed-outline" on={nearStay} onPress={() => setNearStay(true)} />
        <Chip label="City center" icon="business-outline" on={!nearStay} onPress={() => setNearStay(false)} />
      </> : <Chip label="Set your stay" icon="bed-outline" onPress={onSetStay} />}
      {RADII.map(([label, km]) => <Chip key={km} label={label} on={radius === km} onPress={() => setRadius(km)} />)}
    </ChipRow>
    {!tripUsable && <Text style={s.faint}>Add dates to {tripTitle === 'a new trip' ? 'a trip' : tripTitle} to see only what’s on while you’re there.</Text>}

    {!apiUrl && <View style={s.notice}><Ionicons name="information-circle-outline" size={20} color={green} />
      <Text style={[s.muted, s.flex]}>Live events need the Wayfarer server. Connect it to see concerts, shows and games.</Text></View>}
    {loading && <ActivityIndicator color={green} style={s.spinner} />}
    {!!error && <View style={[s.notice, s.noticeBad]}>
      <Text style={[s.error, s.flex]}>{error}</Text>
      <Button label="Try again" secondary onPress={() => setRetry(n => n + 1)} />
    </View>}
    {list && !list.length && !loading && <Text style={s.muted}>No events found. Try another kind, a wider distance or more dates.</Text>}
    {!!list?.length && <Text style={s.faint}>{total > list.length ? 'Showing ' + list.length + ' of ' + total.toLocaleString() : list.length + (list.length === 1 ? ' event' : ' events')}</Text>}

    {groups.map(([date, items]) => <View key={date || 'tba'} style={s.group}>
      <Text style={s.subheading}>{date ? formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' }) : 'Date to be announced'}</Text>
      {items.map(e => <EventCard key={e.id} event={e} miles={distance(origin, e.point) * 0.621371}
        onTickets={() => void openInApp(e.event?.url)} onAdd={() => onAddToTrip(e)} tripTitle={tripTitle} />)}
    </View>)}

    {!!list?.length && !loading && (next !== null ?
      <Button label={loadingMore ? 'Loading…' : 'Show more events'} secondary onPress={() => void loadMore()} disabled={loadingMore} /> :
      <Text style={s.faint}>That’s every listed event for these filters.</Text>)}
    {!!list?.length && <Text style={s.attribution}>Event listings from Ticketmaster. Prices and availability are on the ticket page.</Text>}
  </LazyScrollView>;
}

function EventCard({ event: e, miles, onTickets, onAdd, tripTitle }: {
  event: Place; miles: number; onTickets: () => void; onAdd: () => void; tripTitle: string;
}) {
  const info = e.event;
  const status = info?.status && statusText[info.status];
  const tag = [info?.genre, info?.kind].filter((v, i, all) => v && all.indexOf(v) === i).join(' · ');
  const time = clockTime(info?.time);
  return <View style={s.card}>
    {!!info?.image && <Image source={{ uri: info.image }} style={s.cardPhoto} contentFit="cover" transition={150}
      accessibilityLabel={'Picture for ' + e.title} />}
    <View style={s.cardBody}>
      {!!tag && <Text style={s.label}>{tag}</Text>}
      <Text style={s.cardTitle}>{e.title}</Text>
      <View style={s.inline}>
        <Ionicons name="time-outline" size={15} color="#45633d" />
        <Text style={s.body}>{time || 'Time to be announced'}</Text>
        {!!status && <View style={s.badBadge}><Text style={s.badText}>{status}</Text></View>}
      </View>
      <View style={s.inline}>
        <Ionicons name="location-outline" size={15} color="#45633d" />
        <Text style={[s.muted, s.flex]} numberOfLines={2}>{e.address}</Text>
      </View>
      <Text style={s.travel}>{formatMiles(miles)} away{info?.price ? '  ·  ' + priceText(info.price) : ''}</Text>
      <View style={s.buttonRow}>
        {!!info?.url && <Pressable accessibilityRole="link" onPress={onTickets} style={s.smallButton}>
          <Ionicons name="ticket-outline" size={16} color="#fff" /><Text style={s.smallButtonText}>Get tickets</Text></Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel={'Add ' + e.title + ' to ' + tripTitle} onPress={onAdd}
          style={[s.smallButton, s.smallSecondary]}>
          <Ionicons name="add-circle-outline" size={16} color={green} /><Text style={s.smallSecondaryText}>Add to trip</Text></Pressable>
      </View>
    </View>
  </View>;
}

const s = StyleSheet.create({
  flex: { flex: 1 }, spinner: { marginVertical: 16 },
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 18, paddingBottom: 28, gap: 12 },
  heading: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 27, color: green, fontWeight: '700' },
  subheading: { fontSize: 18, color: green, fontWeight: '800', marginTop: 4 },
  label: { color: '#45633d', fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  muted: { color: '#526660', fontSize: 14, lineHeight: 20 }, faint: { color: '#6c7c76', fontSize: 12, lineHeight: 17 },
  body: { color: '#22392f', fontSize: 15, lineHeight: 21 }, error: { color: '#a33535', fontSize: 14, lineHeight: 20 },
  travel: { color: '#45633d', fontSize: 13, fontWeight: '700' },
  attribution: { color: '#6c7c76', fontSize: 11, textAlign: 'center', marginTop: 4 },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  group: { gap: 10 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, backgroundColor: '#fff', borderRadius: 15, borderWidth: 1, borderColor: '#e7ebe3', flexWrap: 'wrap' },
  noticeBad: { borderColor: '#efcfcf', backgroundColor: '#fff8f7' },
  card: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#e7ebe3', overflow: 'hidden' },
  cardPhoto: { height: 160, backgroundColor: '#ecf0e6' }, cardBody: { padding: 14, gap: 6 },
  cardTitle: { color: '#193a32', fontSize: 18, fontWeight: '800' },
  badBadge: { backgroundColor: '#f8dedc', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  badText: { color: '#9b3b38', fontSize: 11, fontWeight: '800' },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  smallButton: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: green, borderRadius: 12, paddingHorizontal: 12, minHeight: 40 },
  smallButtonText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  smallSecondary: { backgroundColor: '#e7eee2' }, smallSecondaryText: { color: green, fontWeight: '800', fontSize: 13 },
});
