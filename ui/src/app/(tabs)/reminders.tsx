import Ionicons from "@expo/vector-icons/Ionicons";
import {
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ErrorBanner } from "@/components/ErrorBanner";
import { PrimaryButton } from "@/components/PrimaryButton";
import {
  createReminder,
  deleteReminder,
  listReminders,
  parseReminder,
  transcribeAudio,
  type Reminder,
  type ReminderParseResponse,
  type ReminderStatus,
  updateReminder,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  cancelReminderNotification,
  scheduleReminderNotification,
} from "@/lib/notifications";
import { useSpeech } from "@/lib/useSpeech";
import { colors } from "@/theme";

type FilterTab = "open" | "completed" | "all";

function formatDue(dueAt?: string | null): string {
  if (!dueAt) return "To-do";
  const d = new Date(dueAt);
  if (Number.isNaN(d.getTime())) return "To-do";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function RemindersScreen() {
  const { withAuth } = useAuth();
  const { play, stop } = useSpeech(withAuth);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder);

  const [input, setInput] = useState("");
  const [filter, setFilter] = useState<FilterTab>("open");
  const [items, setItems] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingParse, setPendingParse] =
    useState<ReminderParseResponse | null>(null);

  const fetchReminders = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const statusParam: ReminderStatus | undefined =
          filter === "all" ? undefined : filter;
        const res = await withAuth((token) =>
          listReminders(token, {
            status: statusParam,
            limit: 50,
          }),
        );
        setItems(res.items);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not load reminders.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [withAuth, filter],
  );

  useEffect(() => {
    void fetchReminders();
  }, [fetchReminders]);

  const handleParse = async (textToParse?: string) => {
    const query = (textToParse ?? input).trim();
    if (!query) return;
    setParsing(true);
    setError(null);
    setPendingParse(null);
    stop();
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await withAuth((token) =>
        parseReminder(token, { text: query, timezone: tz }),
      );
      if (res.intent === "list_reminders") {
        setFilter("open");
        void fetchReminders();
        void play(res.confirmation_text);
        setInput("");
        return;
      }
      setPendingParse(res);
      void play(res.clarification_question ?? res.confirmation_text);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not understand request.",
      );
    } finally {
      setParsing(false);
    }
  };

  const handleVoiceToggle = async () => {
    setError(null);
    try {
      if (recorderState.isRecording) {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) return;
        const stt = await withAuth((token) =>
          transcribeAudio(token, {
            uri,
            name: "reminder.m4a",
            type: "audio/m4a",
          }),
        );
        if (stt.transcript?.trim()) {
          setInput(stt.transcript.trim());
          await handleParse(stt.transcript.trim());
        }
      } else {
        stop();
        const perm = await AudioModule.requestRecordingPermissionsAsync();
        if (!perm.granted) {
          setError("Microphone permission is required for voice input.");
          return;
        }
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
        });
        await recorder.prepareToRecordAsync();
        recorder.record();
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Voice input failed. Try typing.",
      );
    }
  };

  const handleConfirmDraft = async () => {
    if (!pendingParse?.draft) return;
    setSaving(true);
    setError(null);
    try {
      const { intent, draft } = pendingParse;
      if (intent === "create_reminder" || intent === "create_todo") {
        const created = await withAuth((token) =>
          createReminder(token, {
            title: draft.title,
            notes: draft.notes,
            due_at: draft.due_at,
            timezone: draft.timezone,
            source: "assistant",
          }),
        );
        void scheduleReminderNotification({
          id: created.id,
          title: created.title,
          dueAt: created.due_at,
        });
        void play(`Saved: ${draft.title}`);
      } else if (
        intent === "complete_reminder" ||
        intent === "delete_reminder"
      ) {
        const query = (draft.target_query ?? draft.title).toLowerCase();
        const match = items.find((r) => r.title.toLowerCase().includes(query));
        if (!match) {
          setError(`No matching reminder found for "${draft.title}".`);
          setSaving(false);
          return;
        }
        if (intent === "complete_reminder") {
          await withAuth((token) =>
            updateReminder(token, match.id, { status: "completed" }),
          );
          void play(`Marked ${match.title} as completed.`);
        } else {
          await withAuth((token) => deleteReminder(token, match.id));
          void play(`Deleted ${match.title}.`);
        }
      }
      setPendingParse(null);
      setInput("");
      await fetchReminders();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save reminder.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleComplete = async (item: Reminder) => {
    const nextStatus: ReminderStatus =
      item.status === "completed" ? "open" : "completed";
    try {
      await withAuth((token) =>
        updateReminder(token, item.id, { status: nextStatus }),
      );
      await fetchReminders();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update reminder.",
      );
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await withAuth((token) => deleteReminder(token, id));
      void cancelReminderNotification(id);
      setItems((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not delete reminder.",
      );
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.container}>
        <Text style={styles.heading} accessibilityRole="header">
          Reminders & To-dos
        </Text>
        <Text style={styles.limitationNote}>
          Reminders are saved in your account. Push alerts depend on
          notification permission and device delivery.
        </Text>

        {error ? <ErrorBanner message={error} /> : null}

        <View style={styles.inputCard}>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="e.g. Remind me to take medicine at 9 PM"
            placeholderTextColor={colors.muted}
            accessibilityLabel="Reminder or to-do command"
            returnKeyType="send"
            onSubmitEditing={() => void handleParse()}
          />
          <View style={styles.inputActions}>
            <Pressable
              onPress={() => void handleVoiceToggle()}
              accessibilityRole="button"
              accessibilityLabel={
                recorderState.isRecording ? "Stop voice input" : "Speak reminder"
              }
              style={({ pressed }) => [
                styles.micButton,
                recorderState.isRecording && styles.micRecording,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons
                name={recorderState.isRecording ? "stop" : "mic"}
                size={22}
                color={colors.surface}
              />
            </Pressable>
            <View style={{ flex: 1 }}>
              <PrimaryButton
                label={parsing ? "Understanding..." : "Ask Assistant"}
                onPress={() => void handleParse()}
                disabled={parsing || !input.trim()}
              />
            </View>
          </View>
        </View>

        {pendingParse ? (
          <View style={styles.confirmCard} accessibilityLiveRegion="polite">
            <Text style={styles.confirmTitle}>Confirm Action</Text>
            <Text style={styles.confirmText}>
              {pendingParse.clarification_question ??
                pendingParse.confirmation_text}
            </Text>
            {pendingParse.draft ? (
              <Text style={styles.confirmMeta}>
                {pendingParse.draft.title}
                {pendingParse.draft.due_at
                  ? ` • ${formatDue(pendingParse.draft.due_at)}`
                  : ""}
              </Text>
            ) : null}
            <View style={styles.confirmButtons}>
              {pendingParse.draft ? (
                <View style={{ flex: 1 }}>
                  <PrimaryButton
                    label={saving ? "Saving..." : "Confirm"}
                    onPress={() => void handleConfirmDraft()}
                    disabled={saving}
                  />
                </View>
              ) : null}
              <Pressable
                onPress={() => setPendingParse(null)}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                style={({ pressed }) => [
                  styles.cancelButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View style={styles.filterRow}>
          {(["open", "completed", "all"] as FilterTab[]).map((tab) => {
            const active = filter === tab;
            return (
              <Pressable
                key={tab}
                onPress={() => setFilter(tab)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text
                  style={[styles.filterText, active && styles.filterTextActive]}
                >
                  {tab.charAt(0).toUpperCase() + tab.slice(1)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {loading ? (
          <ActivityIndicator
            size="large"
            color={colors.primary}
            style={{ marginTop: 32 }}
          />
        ) : (
          <FlatList
            data={items}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void fetchReminders(true)}
                tintColor={colors.primary}
              />
            }
            ListEmptyComponent={
              <Text style={styles.emptyText}>
                No {filter === "all" ? "" : `${filter} `}reminders yet.
              </Text>
            }
            renderItem={({ item }) => {
              const done = item.status === "completed";
              return (
                <View style={styles.itemCard}>
                  <Pressable
                    onPress={() => void handleToggleComplete(item)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: done }}
                    accessibilityLabel={`Mark ${item.title} as ${done ? "open" : "completed"}`}
                    style={styles.checkbox}
                  >
                    <Ionicons
                      name={done ? "checkbox" : "square-outline"}
                      size={26}
                      color={done ? colors.primary : colors.muted}
                    />
                  </Pressable>
                  <View style={styles.itemBody}>
                    <Text
                      style={[styles.itemTitle, done && styles.itemTitleDone]}
                    >
                      {item.title}
                    </Text>
                    <Text style={styles.itemMeta}>
                      {formatDue(item.due_at)}
                    </Text>
                    {item.notes ? (
                      <Text style={styles.itemNotes}>{item.notes}</Text>
                    ) : null}
                  </View>
                  <Pressable
                    onPress={() => void handleDelete(item.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${item.title}`}
                    style={styles.deleteBtn}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={22}
                      color={colors.error}
                    />
                  </Pressable>
                </View>
              );
            }}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  heading: {
    fontSize: 28,
    fontWeight: "800",
    color: colors.ink,
    marginBottom: 4,
  },
  limitationNote: {
    fontSize: 13,
    color: colors.muted,
    marginBottom: 12,
  },
  inputCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 12,
    gap: 10,
  },
  input: {
    fontSize: 16,
    color: colors.ink,
    minHeight: 44,
    paddingHorizontal: 10,
    backgroundColor: colors.canvas,
    borderRadius: 10,
  },
  inputActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  micButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  micRecording: {
    backgroundColor: colors.error,
  },
  pressed: {
    opacity: 0.85,
  },
  confirmCard: {
    backgroundColor: colors.accentSoft,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.primary,
    marginBottom: 12,
    gap: 6,
  },
  confirmTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: colors.primary,
    textTransform: "uppercase",
  },
  confirmText: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.ink,
  },
  confirmMeta: {
    fontSize: 14,
    color: colors.muted,
  },
  confirmButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 6,
  },
  cancelButton: {
    paddingHorizontal: 16,
    height: 48,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cancelText: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.ink,
  },
  filterRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  filterPill: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterPillActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  filterText: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.muted,
  },
  filterTextActive: {
    color: colors.surface,
  },
  listContent: {
    paddingBottom: 110,
    gap: 10,
  },
  emptyText: {
    textAlign: "center",
    color: colors.muted,
    fontSize: 16,
    marginTop: 32,
  },
  itemCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 12,
  },
  checkbox: {
    padding: 4,
  },
  itemBody: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.ink,
  },
  itemTitleDone: {
    textDecorationLine: "line-through",
    color: colors.muted,
  },
  itemMeta: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.primary,
  },
  itemNotes: {
    fontSize: 14,
    color: colors.muted,
  },
  deleteBtn: {
    padding: 6,
  },
});
