/**
 * A place on the traveler's trip: its photos, address and hours, the plan for it (day and times),
 * leaving early, and how to get to the next place on that day.
 */
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  addDays, apiUrl, checkStopTimes, closedOn, dayLabel, distance, formatTime, mapPlace, markLeft, momentOf, moveStopToDay,
  Place, removeStop, request, Saved, todayString, Trip, tripDays,
} from './travel';
import { clock, directionsTo, formatMeters, formatSeconds, googleTravelMode, modeIcon, money, RouteOption } from './transit';
import { Gallery, PhotoViewer } from './photos';
import { TimeField } from './DatePicker';
import { guessTicket, setTicket, ticketStatus, ticketUrl } from './tickets';
import type { TicketStatus } from './travel';
import { openInApp } from './browser';

const green = '#123b34';
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const modeName = (mode: string) => mode === 'Walk' ? 'Walking' : mode === 'Cycle' ? 'Cycling' : mode === 'Drive' ? 'Driving' : mode;
const ticketChoices: { value: TicketStatus; label: string }[] = [
  { value: 'none', label: 'Not needed' }, { value: 'needed', label: 'Needed' }, { value: 'have', label: 'I have my ticket' },
];
const isTransit = (mode: string) => !['Walk', 'Cycle', 'Drive', 'Car rental'].includes(mode);

function open(url: string) {
  if (!/^https:\/\//i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
}
function Button({ label, icon, onPress, secondary = false }: { label: string; icon?: keyof typeof Ionicons.glyphMap; onPress: () => void; secondary?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[s.button, secondary && s.secondary]}>
    {icon && <Ionicons name={icon} size={17} color={secondary ? green : '#fff'} />}
    <Text style={secondary ? s.secondaryText : s.buttonText}>{label}</Text>
  </Pressable>;
}

/**
 * The best option for each way of travelling, fastest first, and which one to suggest:
 * walking when it takes 20 minutes or less, otherwise public transit unless it takes more than twice as long as driving.
 */
export function travelChoices(options: RouteOption[]) {
  const best = new Map<string, RouteOption>();
  for (const o of options) {
    const key = isTransit(o.mode) ? 'Transit' : o.mode;
    if (!best.has(key) || o.seconds < best.get(key)!.seconds) best.set(key, o);
  }
  const list = [...best.values()].sort((a, b) => a.seconds - b.seconds);
  const walk = list.find(o => o.mode === 'Walk');
  const transit = list.find(o => isTransit(o.mode));
  const drive = list.find(o => o.mode === 'Drive');
  const suggested = walk && walk.seconds <= 20 * 60 ? walk :
    transit && (!drive || transit.seconds <= drive.seconds * 2) ? transit : drive ?? list[0];
  return { list, suggested };
}

export function StopSheet({ trip, stop, place, next, nextPlace, offset, summary, onUpdate, onClose }: {
  trip: Trip; stop: Saved; place?: Place;
  /** The following stop on the same day, if any. */
  next?: Saved; nextPlace?: Place;
  /** The destination's UTC offset in minutes, when known. */
  offset?: number;
  summary: (place: Place) => string;
  onUpdate: (change: (trip: Trip) => Trip) => void;
  onClose: () => void;
}) {
  const [viewer, setViewer] = useState<number>();
  const [depart, setDepart] = useState(stop.depart ?? '');
  const [leave, setLeave] = useState(stop.leave ?? '');
  const [timeError, setTimeError] = useState('');
  const [routes, setRoutes] = useState<RouteOption[]>();
  const [routeError, setRouteError] = useState('');
  const [loadingRoutes, setLoadingRoutes] = useState(false);
  useEffect(() => { setDepart(stop.depart ?? ''); setLeave(stop.leave ?? ''); setTimeError(''); }, [stop.id, stop.depart, stop.leave]);

  const date = trip.start ? addDays(trip.start, stop.day - 1) : undefined;
  const today = offset === undefined ? todayString() : new Date(Date.now() + offset * 60000).toISOString().slice(0, 10);
  // Leaving is offered on the day of the visit (any day for trips without dates).
  const visitDay = !date || date === today;
  const plannedLeave = date && stop.leave ? momentOf(date, stop.leave, offset) : undefined;
  const days = tripDays(trip);

  // Route options from this place to the next one, leaving now (after leaving early) or at the planned time.
  const from = place?.point, to = nextPlace?.point;
  useEffect(() => {
    if (!apiUrl || !from || !to) { setRoutes(undefined); return; }
    const controller = new AbortController();
    const departAt = stop.left === undefined && plannedLeave && plannedLeave > Date.now() ? new Date(plannedLeave).toISOString() : undefined;
    setLoadingRoutes(true); setRouteError(''); setRoutes(undefined);
    request<{ options: RouteOption[] }>('/transit/plan', { origin: from, destination: to, ...(departAt ? { departAt } : {}) }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setRoutes(result.options); })
      .catch(error => { if (!controller.signal.aborted) setRouteError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRoutes(false); });
    return () => controller.abort();
  }, [place?.id, nextPlace?.id, stop.left, plannedLeave]);

  function saveTimes() {
    const error = checkStopTimes({ depart, leave });
    if (error) { setTimeError(error); return; }
    onUpdate(t => ({ ...t, stops: t.stops.map(item => {
      if (item.id !== stop.id) return item;
      const { depart: _d, leave: _l, ...rest } = item;
      return { ...rest, ...(depart ? { depart } : {}), ...(leave ? { leave } : {}) };
    }) }));
  }
  function cancelPlace() {
    Alert.alert('Remove ' + (place?.title ?? 'this place') + '?', 'It will be taken off your list for this trip, along with its reminders.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => { onUpdate(t => removeStop(t, stop.id)); onClose(); } },
    ]);
  }

  const hoursIndex = ((date ? new Date(date + 'T00:00:00Z').getUTCDay() : new Date().getDay()) + 6) % 7;
  const choices = routes ? travelChoices(routes) : undefined;
  const nextName = nextPlace?.title ?? 'the next place';
  const km = from && to ? distance(from, to) : undefined;
  const ticket = ticketStatus(stop, place);
  const guess = guessTicket(place);
  const changed = depart !== (stop.depart ?? '') || leave !== (stop.leave ?? '');

  return <>
    <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <View style={s.header}>
        <Text style={s.title}>{place?.title ?? 'Saved place'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={s.close}>
          <Ionicons name="close" size={22} color={green} /></Pressable>
      </View>
      {!place && <ActivityIndicator color={green} />}
      {place && <>
        <Gallery place={place} onOpen={setViewer} />
        <Text style={s.note}>{summary(place)}</Text>
        {!!place.address && <View style={s.inline}><Ionicons name="location-outline" size={17} color={green} />
          <Text style={[s.body, s.flex]}>{place.address}</Text></View>}
        <View style={s.buttons}>
          <Button secondary icon="navigate-outline" label="Directions" onPress={() => open(mapPlace(place))} />
          {!!place.website && <Button secondary icon="globe-outline" label="Website" onPress={() => void openInApp(place.website)} />}
        </View>
        {!place.event && <View style={s.card}>
          <Text style={s.subheading}>Hours of operation</Text>
          {place.hours?.length ? place.hours.map((line, i) => <Text key={i} style={i === hoursIndex ? s.today : s.muted}>{line}</Text>) :
            <Text style={s.muted}>{place.example ? 'Sample place · hours aren’t available.' : 'Google doesn’t list hours for this place.'}</Text>}
          {!!date && closedOn(place, date) && <Text style={s.error}>Usually closed on {weekdays[hoursIndex]}s. Consider moving it to another day.</Text>}
        </View>}
        <View style={s.card}>
          <Text style={s.subheading}>Tickets</Text>
          {ticket === 'needed' && <View style={s.inline}><Ionicons name="ticket-outline" size={18} color="#a33535" />
            <Text style={[s.error, s.flex]}>{stop.ticket || place.event ? 'Ticket needed. Buy it before you go.' : 'Likely needs a ticket. Check before you go.'}</Text></View>}
          {ticket === 'have' && <View style={s.inline}><Ionicons name="checkmark-circle" size={18} color="#1d7a46" />
            <Text style={[s.rowTitle, s.flex]}>You have your ticket</Text></View>}
          {ticket === undefined && <Text style={s.muted}>Not sure if this place needs a ticket. Check its website before you go.</Text>}
          {ticket === 'none' && !stop.ticket && <Text style={s.muted}>Usually free to visit. Change this if it needs a ticket.</Text>}
          <View style={s.chips}>{ticketChoices.map(choice =>
            <Pressable key={choice.value} accessibilityRole="button" accessibilityState={{ selected: ticket === choice.value }}
              onPress={() => onUpdate(t => setTicket(t, stop.id, choice.value))}
              style={[s.chip, ticket === choice.value && s.chipOn]}>
              <Text style={ticket === choice.value ? s.chipTextOn : s.chipText}>{choice.label}</Text>
            </Pressable>)}</View>
          {!!stop.ticket && guess !== undefined && <Pressable accessibilityRole="button" onPress={() => onUpdate(t => setTicket(t, stop.id, undefined))}>
            <Text style={s.faint}>Use Wayfarer’s guess ({guess === 'needed' ? 'likely needs a ticket' : 'usually free'})</Text></Pressable>}
          {ticket !== 'none' && ticket !== 'have' && <>
            <Button icon="ticket-outline" label="Buy tickets" onPress={() => void openInApp(ticketUrl(place))} />
            <Text style={s.faint}>{place.event?.url ? 'Opens the event’s page on ' + place.event.source + '.' : place.website ? 'Opens the place’s official website.' : 'Searches the web for this place’s tickets.'} Buy only from the official site or a seller you trust.</Text>
          </>}
        </View>
      </>}

      <View style={s.card}>
        <Text style={s.subheading}>Your plan</Text>
        <Text style={s.muted}>{dayLabel(trip, stop.day)}</Text>
        {days > 1 && <>
          <Text style={s.label}>Visit on</Text>
          <View style={s.chips}>{Array.from({ length: days }, (_, i) => i + 1).map(d =>
            <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected: d === stop.day }}
              accessibilityLabel={dayLabel(trip, d)} onPress={() => onUpdate(t => moveStopToDay(t, stop.id, d))}
              style={[s.chip, d === stop.day && s.chipOn]}>
              <Text style={d === stop.day ? s.chipTextOn : s.chipText}>Day {d}</Text>
            </Pressable>)}</View>
        </>}
        <TimeField label="Best time to head out" value={depart} onChange={value => { setDepart(value); setTimeError(''); }} />
        <TimeField label={next ? 'Time to leave for ' + nextName : 'Time to leave'} value={leave} onChange={value => { setLeave(value); setTimeError(''); }} />
        {!!timeError && <Text style={s.error}>{timeError}</Text>}
        {changed && <Button label="Save times" onPress={saveTimes} />}
        {!trip.start && (!!stop.depart || !!stop.leave) && <Text style={s.muted}>Add dates to the trip to get reminders at these times.</Text>}
        <Button secondary icon="trash-outline" label="Remove from my list" onPress={cancelPlace} />
      </View>

      {visitDay && <View style={s.card}>
        {stop.left === undefined ? <>
          <Text style={s.subheading}>Ready to go?</Text>
          <Text style={s.muted}>{plannedLeave && plannedLeave > Date.now() ? 'You planned to leave at ' + formatTime(stop.leave!) + '. ' : ''}
            Leaving now cancels the reminder to leave{next ? ' and the reminder to head out to ' + nextName : ''}.</Text>
          <Button icon="exit-outline" label={plannedLeave && plannedLeave > Date.now() ? 'Leave early' : 'Leave now'}
            onPress={() => onUpdate(t => markLeft(t, stop.id, Date.now()))} />
        </> : <>
          <View style={s.inline}><Ionicons name="checkmark-circle" size={18} color="#1d7a46" />
            <Text style={[s.rowTitle, s.flex]}>You left at {clock(stop.left)}</Text></View>
          <Button secondary label="Undo" onPress={() => onUpdate(t => markLeft(t, stop.id, undefined))} />
        </>}
      </View>}

      <View style={s.card}>
        <Text style={s.subheading}>{next ? 'Getting to ' + nextName : 'Next place'}</Text>
        {!next && <Text style={s.muted}>This is the last place on {dayLabel(trip, stop.day)}.</Text>}
        {!!next && (!from || !to) && <Text style={s.muted}>Loading place details…</Text>}
        {!!next && km !== undefined && <Text style={s.muted}>{formatMeters(km * 1000)} away in a straight line.</Text>}
        {loadingRoutes && <ActivityIndicator color={green} />}
        {!!routeError && <Text style={s.error}>{routeError}</Text>}
        {choices?.list.length === 0 && <Text style={s.muted}>No routes found. Try the links below.</Text>}
        {choices?.list.map((o, i) => {
          const lines = o.steps.filter(step => step.line).map(step => step.line!.name);
          const tip = o === choices.suggested;
          return <Pressable key={i} accessibilityRole="button" style={[s.route, tip && s.routeTip]}
            accessibilityLabel={modeName(o.mode) + ', ' + formatSeconds(o.seconds) + (tip ? ', suggested' : '') + '. Opens directions in Google Maps.'}
            onPress={() => open(directionsTo(to!, googleTravelMode(o.mode), from, nextPlace?.example ? undefined : nextPlace?.id))}>
            <View style={s.icon}><Ionicons name={modeIcon(o.mode)} size={20} color={green} /></View>
            <View style={s.flex}>
              <Text style={s.rowTitle}>{modeName(o.mode)}{tip ? '  ·  Suggested' : ''}</Text>
              <Text style={s.muted}>{[formatMeters(o.meters), lines.length ? lines.join(' → ') : '', o.leave ? 'Leave ' + clock(o.leave) : '',
                o.arrive ? 'Arrive ' + clock(o.arrive) : '', o.fare ? money(o.fare) : ''].filter(Boolean).join(' · ')}</Text>
            </View>
            <Text style={s.duration}>{formatSeconds(o.seconds)}</Text>
          </Pressable>;
        })}
        {!!next && !!to && (!apiUrl || !!routeError) && (['Walk', 'Transit', 'Drive'] as const).map(mode =>
          <Pressable key={mode} accessibilityRole="button" style={s.route}
            onPress={() => open(directionsTo(to, googleTravelMode(mode), from, nextPlace?.example ? undefined : nextPlace?.id))}>
            <View style={s.icon}><Ionicons name={modeIcon(mode)} size={20} color={green} /></View>
            <Text style={[s.rowTitle, s.flex]}>{modeName(mode)} directions in Google Maps</Text>
            <Ionicons name="open-outline" size={16} color="#61736c" />
          </Pressable>)}
        {!!choices?.list.length && <Text style={s.faint}>Tap an option for turn-by-turn directions. Times are scheduled estimates from Google.</Text>}
      </View>
      {(!!place && !place.example || !!routes) && <Text style={s.attribution}>Google Maps</Text>}
    </ScrollView>
    {place && viewer !== undefined && <PhotoViewer place={place} start={viewer} onClose={() => setViewer(undefined)} />}
  </>;
}

const s = StyleSheet.create({
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', padding: 18, paddingBottom: 28, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  title: { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', fontSize: 31, color: green, fontWeight: '700', flexShrink: 1 },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e7eee2', alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 }, inline: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  body: { color: '#193a32', fontSize: 15, lineHeight: 21 },
  muted: { color: '#526660', fontSize: 14, lineHeight: 20 }, faint: { color: '#61736c', fontSize: 12 },
  today: { color: '#193a32', fontSize: 14, lineHeight: 20, fontWeight: '800' },
  error: { color: '#a33535', fontSize: 14, lineHeight: 20 },
  note: { color: '#45633d', fontSize: 13, fontWeight: '700' },
  label: { color: green, fontWeight: '700' },
  subheading: { fontSize: 18, color: green, fontWeight: '800' },
  rowTitle: { color: '#193a32', fontSize: 15, fontWeight: '800' },
  card: { gap: 10, padding: 14, backgroundColor: '#fff', borderRadius: 17, borderWidth: 1, borderColor: '#e7ebe3' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexDirection: 'row', gap: 7, paddingVertical: 12, paddingHorizontal: 14, minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: green, borderRadius: 13 },
  buttonText: { color: '#fff', fontWeight: '700' },
  secondary: { backgroundColor: '#e7eee2' }, secondaryText: { color: green, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: { borderRadius: 24, backgroundColor: '#e7eee2', paddingHorizontal: 12, paddingVertical: 9, minHeight: 39, justifyContent: 'center' },
  chipOn: { backgroundColor: green }, chipText: { fontSize: 13, fontWeight: '700', color: green }, chipTextOn: { fontSize: 13, fontWeight: '700', color: '#fff' },
  route: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 13, borderWidth: 1, borderColor: '#e7ebe3', minHeight: 52 },
  routeTip: { borderColor: green, borderWidth: 2, backgroundColor: '#f2f7ef' },
  icon: { width: 38, height: 38, borderRadius: 12, backgroundColor: '#ecf0e6', alignItems: 'center', justifyContent: 'center' },
  duration: { color: green, fontSize: 15, fontWeight: '800' },
  attribution: { color: '#5a6965', fontSize: 12, fontWeight: '700', alignSelf: 'flex-end' },
});
