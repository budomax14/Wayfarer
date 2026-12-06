import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { TripReminder } from './travel';

// Local notifications only (trip and departure reminders, disruption alerts). No push service is used.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** True when notifications may be shown. With `ask`, prompts the traveler if the system still allows asking. */
export async function notificationsAllowed(ask: boolean) {
  let status = await Notifications.getPermissionsAsync();
  if (!status.granted && ask && status.canAskAgain) status = await Notifications.requestPermissionsAsync();
  if (status.granted && Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('travel', { name: 'Travel alerts', importance: Notifications.AndroidImportance.HIGH });
  }
  return status.granted;
}

// iOS keeps at most 64 pending local notifications per app; leave room for transit departure reminders.
const MAX_TRIP_REMINDERS = 50;
const isTripReminder = (n: Notifications.NotificationRequest) =>
  (n.content.data as { kind?: string } | undefined)?.kind === 'trip';

// Syncs run one after another so overlapping calls can't leave duplicate reminders behind.
let queue: Promise<unknown> = Promise.resolve();
/**
 * Replaces the scheduled trip reminders with `wanted` (the soonest ones, up to the system limit).
 * Does nothing without notification permission. Resolves to how many reminders are scheduled.
 */
export function syncTripReminders(wanted: TripReminder[]): Promise<number> {
  const run = queue.then(() => replaceTripReminders(wanted));
  queue = run.catch(() => undefined);
  return run;
}
async function replaceTripReminders(wanted: TripReminder[]) {
  if (!(await notificationsAllowed(false))) return 0;
  const scheduled = (await Notifications.getAllScheduledNotificationsAsync()).filter(isTripReminder);
  await Promise.all(scheduled.map(n => Notifications.cancelScheduledNotificationAsync(n.identifier)));
  const list = wanted.filter(r => r.at > Date.now() + 5000).slice(0, MAX_TRIP_REMINDERS);
  for (const r of list) {
    await Notifications.scheduleNotificationAsync({
      content: { title: r.title, body: r.body, data: { kind: 'trip', tripId: r.tripId, key: r.key } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.at),
        ...(Platform.OS === 'android' ? { channelId: 'travel' } : {}) },
    });
  }
  return list.length;
}
