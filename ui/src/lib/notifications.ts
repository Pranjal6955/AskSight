import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

export async function scheduleReminderNotification(input: {
  id: string;
  title: string;
  dueAt?: string | null;
}): Promise<boolean> {
  if (Platform.OS === "web" || !input.dueAt) return false;
  const triggerDate = new Date(input.dueAt);
  if (Number.isNaN(triggerDate.getTime()) || triggerDate <= new Date()) {
    return false;
  }

  try {
    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== "granted") {
      const req = await Notifications.requestPermissionsAsync();
      status = req.status;
    }
    if (status !== "granted") return false;

    await Notifications.scheduleNotificationAsync({
      identifier: `reminder-${input.id}`,
      content: {
        title: "AskSight Reminder",
        body: input.title,
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function cancelReminderNotification(id: string): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    await Notifications.cancelScheduledNotificationAsync(`reminder-${id}`);
  } catch {
    // Ignore if not scheduled or unsupported.
  }
}
