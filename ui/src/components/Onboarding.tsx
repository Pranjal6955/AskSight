import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/lib/auth";
import { getOnboardingSeen, setOnboardingSeen } from "@/lib/storage";
import { useSpeech } from "@/lib/useSpeech";
import { colors, radius, spacing } from "@/theme";

const STEPS = [
  {
    emoji: "📷",
    title: "Take a photo",
    body: "Point your phone at what you want to know, then tap Take a photo.",
  },
  {
    emoji: "🎙️",
    title: "Choose what to ask",
    body: "Tap Describe for a quick description, or use the microphone to ask your own question.",
  },
  {
    emoji: "🔊",
    title: "Listen",
    body: "Tap Get answer. Then use Listen again any time you want to hear the answer.",
  },
];

export function Onboarding() {
  const { withAuth } = useAuth();
  const [visible, setVisible] = useState(false);
  const [step, setStep] = useState(0);
  const [readAgain, setReadAgain] = useState(0);
  const speech = useSpeech(withAuth);
  const { play: playSpeech, cancel: cancelSpeech } = speech;

  useEffect(() => {
    let active = true;
    getOnboardingSeen().then((seen) => {
      if (active) setVisible(!seen);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const stepInfo = STEPS[step];
    void playSpeech(`${stepInfo.title}. ${stepInfo.body}`).catch(() => {
      // The written step stays on screen when speech is unavailable.
    });
    return () => cancelSpeech();
  }, [visible, step, readAgain, playSpeech, cancelSpeech]);

  async function finish() {
    speech.cancel();
    try {
      await setOnboardingSeen();
    } catch {
      // Keep the session usable even when storage is blocked.
    }
    setVisible(false);
  }

  if (!visible) return null;

  const current = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <SafeAreaView
      style={[StyleSheet.absoluteFill, styles.overlay]}
      edges={["top", "bottom"]}
    >
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.progressRow}>
          <Text style={styles.progress}>
            Step {step + 1} of {STEPS.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Skip the introduction"
            onPress={() => void finish()}
            style={({ pressed }) => [styles.skip, pressed && styles.pressed]}
          >
            <Text style={styles.skipText}>Skip</Text>
          </Pressable>
        </View>

        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.illustration}
        >
          <Text style={styles.emoji}>{current.emoji}</Text>
        </View>

        <Text accessibilityRole="header" style={styles.title}>
          {current.title}
        </Text>
        <Text style={styles.body}>{current.body}</Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Read this step again"
          onPress={() => setReadAgain((count) => count + 1)}
          style={({ pressed }) => [styles.readAgain, pressed && styles.pressed]}
        >
          <Ionicons name="volume-high" size={26} color={colors.primary} />
          <Text style={styles.readAgainText}>Read again</Text>
        </Pressable>

        {speech.loading || speech.active || speech.playing ? (
          <View style={styles.speechControls}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                speech.playing ? "Pause reading" : "Resume reading"
              }
              accessibilityState={{ busy: speech.loading }}
              disabled={speech.loading}
              onPress={speech.toggle}
              style={({ pressed }) => [
                styles.speechControl,
                pressed && styles.pressed,
              ]}
            >
              {speech.loading ? (
                <ActivityIndicator color={colors.primary} size="small" />
              ) : (
                <Ionicons
                  name={speech.playing ? "pause" : "play"}
                  size={24}
                  color={colors.primary}
                />
              )}
              <Text style={styles.speechControlText}>
                {speech.playing ? "Pause" : "Resume"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop reading"
              onPress={speech.stop}
              style={({ pressed }) => [
                styles.speechStop,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons name="stop" size={22} color={colors.ink} />
              <Text style={styles.speechControlText}>Stop</Text>
            </Pressable>
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={last ? "Start using AskSight" : "Next step"}
          onPress={() => (last ? void finish() : setStep(step + 1))}
          style={({ pressed }) => [styles.next, pressed && styles.pressed]}
        >
          {last ? (
            <Ionicons name="checkmark" size={30} color={colors.white} />
          ) : null}
          <Text style={styles.nextText}>
            {last ? "Start using AskSight" : "Next"}
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  overlay: {
    zIndex: 10,
    backgroundColor: colors.canvas,
  },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    gap: spacing.lg,
    padding: spacing.xxl,
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  progress: {
    color: colors.muted,
    fontSize: 20,
    fontWeight: "700",
  },
  skip: {
    minHeight: 56,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
  },
  skipText: {
    color: colors.primary,
    fontSize: 20,
    fontWeight: "800",
  },
  illustration: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 140,
    borderRadius: radius.xl,
    backgroundColor: colors.accentSoft,
  },
  emoji: {
    fontSize: 72,
  },
  title: {
    color: colors.ink,
    fontSize: 36,
    lineHeight: 44,
    fontWeight: "800",
    textAlign: "center",
  },
  body: {
    color: colors.ink,
    fontSize: 26,
    lineHeight: 36,
    textAlign: "center",
  },
  readAgain: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  readAgainText: {
    color: colors.primary,
    fontSize: 22,
    fontWeight: "800",
  },
  speechControls: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  speechControl: {
    flex: 1,
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  speechStop: {
    minWidth: 120,
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  speechControlText: {
    color: colors.ink,
    fontSize: 20,
    fontWeight: "800",
  },
  next: {
    minHeight: 76,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  nextText: {
    color: colors.white,
    fontSize: 26,
    fontWeight: "800",
  },
  pressed: {
    opacity: 0.7,
  },
});
