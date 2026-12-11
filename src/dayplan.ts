/**
 * Day plans: works out when the traveler arrives at and leaves each place on a day, from the time they head out
 * to the first place, the time they want to spend at each one and an estimate of the travel time between them.
 * Checks the plan against Google's opening hours, suggests another day for a place that doesn't fit,
 * orders a day by route from where the traveler is staying, and builds the day's reminders.
 *
 * Times are minutes after midnight on the day, in the destination's local time (the same clock as opening hours).
 */
import { addDays, distance, formatTime, momentOf, moveStopToDay, tripDays, validTime } from './travel';
import type { Place, Point, Saved, Trip, TripReminder } from './travel';
import { stillNeedsTicket } from './tickets';

export type Problem =
  | { kind: 'closed-day' }
  | { kind: 'closed'; closes?: number }
  | { kind: 'short'; closes: number; minutes: number };
export type Slot = {
  stop: Saved;
  /** When the traveler heads out to this place, arrives, and leaves it. Unknown until the day has a start time. */
  headOut?: number; travel?: number; arrive?: number; leave?: number;
  /** Set when the traveler arrives before opening and waits until this time. */
  opensAt?: number;
  /** Closing time of the opening period the visit falls in. */
  closes?: number;
  problem?: Problem;
  /** The latest time to leave this place and still reach the next one with the time wanted there before it closes. */
  mustLeaveBy?: number;
};
export type PlanHelpers = {
  placeOf: (stop: Saved) => Place | undefined;
  /** Where the day's route starts (the traveler's stay), when known. */
  start?: Point;
};

export const SPEND_OPTIONS = [30, 60, 90, 120, 180, 240];
export const toClock = (minutes: number) =>
  String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(Math.round(minutes) % 60).padStart(2, '0');
const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** "9:30 AM", with "next day" past midnight. */
export const clockText = (minutes: number) => formatTime(toClock(minutes)) + (minutes >= 1440 ? ' (next day)' : '');
export const spendText = (minutes: number) =>
  minutes < 60 ? minutes + ' min' : (minutes / 60 % 1 ? (minutes / 60).toFixed(1) : String(minutes / 60)) + (minutes === 60 ? ' hr' : ' hrs');

/**
 * Estimated door-to-door minutes between two places: walking for short hops, otherwise an average city pace
 * for transit or driving plus 10 minutes for waiting and parking. Rounded up to 5 minutes.
 */
export function travelEstimate(a: Point, b: Point) {
  const km = distance(a, b) * 1.3;
  const minutes = km <= 1.5 ? km / 4.8 * 60 : 10 + km / 25 * 60;
  return Math.max(5, Math.ceil(minutes / 5) * 5);
}

/**
 * Opening periods on a calendar date as [open, close) minute ranges, including any that started the day before
 * and run past midnight. `undefined` when Google has no structured hours; `[]` when the place is closed that day.
 */
export function openRanges(place: Place, date: string): [number, number][] | undefined {
  const periods = place.periods;
  if (!periods?.length) return undefined;
  if (periods.some(p => !p.close)) return [[0, 1440 * 2]];
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const ranges: [number, number][] = [];
  for (const { open, close } of periods) {
    const start = open.hour * 60 + open.minute;
    let length = ((close!.day - open.day + 7) % 7) * 1440 + close!.hour * 60 + close!.minute - start;
    if (length <= 0) length += 7 * 1440;
    if (open.day === weekday) ranges.push([start, start + length]);
    else if ((open.day + 1) % 7 === weekday && start + length > 1440) ranges.push([start - 1440, start + length - 1440]);
  }
  return ranges.sort((a, b) => a[0] - b[0]);
}

/** Works out a day's timeline and checks each place against its opening hours. */
export function planDay(trip: Trip, day: number, { placeOf, start }: PlanHelpers): Slot[] {
  const date = trip.start ? addDays(trip.start, day - 1) : undefined;
  const stops = trip.stops.filter(stop => stop.day === day);
  const slots: Slot[] = [];
  let clock: number | undefined;
  let from = start;
  stops.forEach((stop, i) => {
    const place = placeOf(stop);
    const point = place?.point;
    const ranges = date && place ? openRanges(place, date) : undefined;
    const slot: Slot = { stop };
    const set = stop.depart && validTime(stop.depart) ? toMinutes(stop.depart) : undefined;
    const headOut = i === 0 ? set : clock === undefined ? set : Math.max(clock, set ?? clock);
    if (headOut !== undefined) {
      slot.headOut = headOut;
      slot.travel = from && point ? travelEstimate(from, point) : 0;
      let arrive = headOut + slot.travel;
      if (ranges) {
        const current = ranges.find(([o, c]) => o <= arrive && arrive < c);
        const later = ranges.find(([o]) => o > arrive);
        const range = current ?? later;
        if (!current && later) { slot.opensAt = later[0]; arrive = later[0]; }
        if (range) slot.closes = range[1];
        else slot.problem = ranges.length ? { kind: 'closed', closes: ranges[ranges.length - 1][1] } : { kind: 'closed-day' };
      }
      slot.arrive = arrive;
      const manual = stop.leave && validTime(stop.leave) ? Math.max(toMinutes(stop.leave), arrive) : undefined;
      slot.leave = manual ?? (stop.spend ? arrive + stop.spend : undefined);
      const wanted = stop.spend ?? (slot.leave !== undefined ? slot.leave - arrive : 0);
      if (!slot.problem && slot.closes !== undefined && wanted && arrive + wanted > slot.closes) {
        slot.problem = { kind: 'short', closes: slot.closes, minutes: Math.max(0, slot.closes - arrive) };
      }
    } else if (ranges && !ranges.length) slot.problem = { kind: 'closed-day' };
    clock = slot.leave;
    from = point ?? from;
    slots.push(slot);
  });
  // How late each place can be left while still making the next one with the wanted time before it closes.
  slots.forEach((slot, i) => {
    const next = slots[i + 1];
    if (slot.leave === undefined || !next || next.closes === undefined || next.travel === undefined || next.problem) return;
    slot.mustLeaveBy = next.closes - (next.stop.spend ?? 0) - next.travel;
  });
  return slots;
}

/** A message for a problem, e.g. "Closes at 5:00 PM: you'd only have 20 min there." */
export function problemText(problem: Problem, weekday?: string) {
  if (problem.kind === 'closed-day') return 'Closed ' + (weekday ? 'on ' + weekday + 's' : 'that day') + '.';
  if (problem.kind === 'closed') return problem.closes !== undefined ? 'Closes at ' + clockText(problem.closes) + ', before you’d get there.' : 'Closed when you’d get there.';
  const left = problem.minutes < 60 ? problem.minutes + ' min' :
    Math.floor(problem.minutes / 60) + ' hr' + (problem.minutes % 60 ? ' ' + (problem.minutes % 60) + ' min' : '');
  return 'Closes at ' + clockText(problem.closes) + (problem.minutes ? ': you’d only have ' + left + ' there.' : ', as you’d arrive.');
}

/** The first other day where a place fits (added last on that day), or undefined. */
export function dayThatFits(trip: Trip, stopId: string, helpers: PlanHelpers) {
  const current = trip.stops.find(stop => stop.id === stopId)?.day;
  for (let day = 1; day <= tripDays(trip); day++) {
    if (day === current) continue;
    const moved = moveStopToDay(trip, stopId, day);
    const slot = planDay(moved, day, helpers).find(s => s.stop.id === stopId);
    // A day without a start time can only be checked for being closed all day.
    if (slot && !slot.problem && (slot.arrive !== undefined || trip.start)) return day;
  }
  return undefined;
}

/**
 * Orders a day's places by route from `start`: nearest first, then the nearest to that, and so on.
 * Places without a location keep their order at the end. The day's start time stays with the first place.
 */
export function orderByRoute(trip: Trip, day: number, start: Point, placeOf: (stop: Saved) => Place | undefined): Trip {
  const stops = trip.stops.filter(stop => stop.day === day);
  if (stops.length < 2) return trip;
  const dayStart = stops[0].depart;
  const located = stops.filter(stop => placeOf(stop)?.point);
  const route: Saved[] = [];
  let here = start;
  while (located.length) {
    let best = 0;
    located.forEach((stop, i) => { if (distance(here, placeOf(stop)!.point) < distance(here, placeOf(located[best])!.point)) best = i; });
    const [next] = located.splice(best, 1);
    route.push(next);
    here = placeOf(next)!.point;
  }
  let ordered = [...route, ...stops.filter(stop => !placeOf(stop)?.point)];
  if (dayStart && ordered[0] !== stops[0]) {
    ordered = ordered.map((stop, i) => {
      if (i === 0 && !stop.depart) return { ...stop, depart: dayStart };
      if (stop === stops[0]) { const { depart: _d, ...rest } = stop; return rest; }
      return stop;
    });
  }
  const others = trip.stops.filter(stop => stop.day !== day);
  return { ...trip, stops: [...others, ...ordered] };
}

/**
 * Every reminder a dated trip needs: head out to a place (the times the traveler set), leave a place
 * (set, or worked out from the time to spend), and "running behind?" before the latest time to leave
 * for the next place to make it before it closes. Leaving a place early drops its remaining reminders.
 * Also, at 6 PM the day before, a reminder to buy the tickets still needed for that day's places.
 */
export function tripReminders(trip: Trip, tripName: string, name: (stop: Saved) => string | undefined,
  offset: number | undefined, helpers: PlanHelpers, now = Date.now()): TripReminder[] {
  if (!trip.start) return [];
  const result: TripReminder[] = [];
  for (let day = 1; day <= tripDays(trip); day++) {
    const date = addDays(trip.start, day - 1);
    const at = (minutes: number) => momentOf(date, '00:00', offset) + minutes * 60000;
    const slots = planDay(trip, day, helpers);
    const ticketsNeeded = slots.filter(({ stop }) => stillNeedsTicket(stop, helpers.placeOf(stop))).map(({ stop }) => name(stop) ?? 'a place');
    if (ticketsNeeded.length) result.push({
      key: trip.id + ':tickets:' + day, tripId: trip.id, at: at(-6 * 60),
      title: 'Tickets for tomorrow',
      body: tripName + ' · Day ' + day + '. You still need tickets for ' +
        (ticketsNeeded.length > 1 ? ticketsNeeded.slice(0, -1).join(', ') + ' and ' + ticketsNeeded[ticketsNeeded.length - 1] : ticketsNeeded[0]) + '.',
    });
    slots.forEach((slot, i) => {
      const { stop } = slot;
      const here = name(stop) ?? 'your next stop';
      const next = slots[i + 1];
      const nextName = next ? name(next.stop) ?? 'your next stop' : undefined;
      const leftBefore = i > 0 && slots[i - 1].stop.left !== undefined;
      if (stop.depart && validTime(stop.depart) && !leftBefore) result.push({
        key: trip.id + ':' + stop.id + ':depart', tripId: trip.id, at: at(slot.headOut ?? toMinutes(stop.depart)),
        title: 'Time to head out to ' + here,
        body: tripName + ' · Day ' + day + (slot.leave !== undefined ? '. You planned to leave at ' + clockText(slot.leave) + '.' : '.'),
      });
      if (stop.left !== undefined) return;
      if (slot.leave !== undefined) result.push({
        key: trip.id + ':' + stop.id + ':leave', tripId: trip.id, at: at(slot.leave),
        title: nextName ? 'Time to leave for ' + nextName : 'Time to leave ' + here,
        body: tripName + ' · Day ' + day + (nextName ? '. Wrap up at ' + here + '.' : '. That was the last planned stop of the day.'),
      });
      // Only when there is slack after the planned leave time; otherwise the leave reminder already covers it.
      if (slot.mustLeaveBy !== undefined && slot.leave !== undefined && next?.closes !== undefined && slot.mustLeaveBy - 10 > slot.leave) {
        result.push({
          key: trip.id + ':' + stop.id + ':late', tripId: trip.id, at: at(slot.mustLeaveBy - 10),
          title: 'Running behind?',
          body: 'Leave ' + here + ' by ' + clockText(slot.mustLeaveBy) + ' to reach ' + nextName + ' before it closes at ' +
            clockText(next.closes) + (next.stop.spend ? ' with ' + spendText(next.stop.spend) + ' there' : '') + '.',
        });
      }
    });
  }
  return result.filter(r => r.at > now).sort((a, b) => a.at - b.at);
}
