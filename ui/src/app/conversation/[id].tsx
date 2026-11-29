import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import * as api from "@/lib/api";
import type { ConversationDetail } from "@/lib/api";
import { API_URL } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useSpeech } from "@/lib/useSpeech";
import { useVoiceQuestion } from "@/lib/useVoiceQuestion";
import { colors, radius, spacing } from "@/theme";

export default function ConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { accessToken, withAuth } = useAuth();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const speech = useSpeech(withAuth);
  const { cancel: cancelSpeech } = speech;
  const voice = useVoiceQuestion(withAuth, reportError);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setLoading(true);
      setError(null);
      void withAuth((token) => api.conversation(token, id))
        .then((data) => {
          if (active) setDetail(data);
        })
        .catch((cause: unknown) => {
          if (active) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Could not open this conversation.",
            );
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
        cancelSpeech();
      };
    }, [cancelSpeech, id, withAuth]),
  );

  async function reportError(message: string) {
    setError(message);
    try {
      await speech.play(message);
    } catch {
      // The visible alert already explains the failure.
    }
  }

  async function send() {
    const trimmed = question.trim();
    if (!detail || !trimmed || sending || voice.recording || voice.busy) return;
    setSending(true);
    setError(null);
    try {
      const result = await withAuth((token) =>
        api.ask(token, {
          image_id: detail.image_id,
          mode: "custom",
          question: trimmed,
          conversation_id: id,
        }),
      );
      setDetail((current) =>
        current
          ? {
              ...current,
              messages: [
                ...current.messages,
                {
                  id: `${result.entry_id}-u`,
                  role: "user",
                  content: trimmed,
                  model_version: null,
                  created_at: result.created_at,
                },
                {
                  id: `${result.entry_id}-a`,
                  role: "assistant",
                  content: result.answer,
                  model_version: result.model_version,
                  created_at: result.created_at,
                },
              ],
            }
          : current,
      );
      setQuestion("");
      await speech.play(result.answer);
    } catch (cause) {
      await reportError(
        cause instanceof Error ? cause.message : "Could not get an answer.",
      );
    } finally {
      setSending(false);
    }
  }

  async function speakQuestion() {
    setError(null);
    const transcript = await voice.toggle();
    if (transcript) setQuestion(transcript);
  }

  async function listen(message: api.ConversationMessage) {
    if (speakingId !== null) return;
    setSpeakingId(message.id);
    setError(null);
    try {
      await speech.play(message.content);
    } catch {
      setError("Could not play this answer.");
    } finally {
      setSpeakingId(null);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => router.back()}
            style={({ pressed }) => [
              styles.backButton,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name="arrow-back" size={26} color={colors.primary} />
          </Pressable>
          <View style={styles.headerText}>
            <Text
              accessibilityRole="header"
              style={styles.title}
              numberOfLines={1}
            >
              {detail?.title || "Conversation"}
            </Text>
            <Text style={styles.subtitle}>
              {detail ? `${detail.messages.length} messages` : "AskSight"}
            </Text>
          </View>
          {detail && accessToken ? (
            <View style={styles.photoFrame}>
              <Image
                accessibilityLabel="Photo for this conversation"
                accessible
                cachePolicy="memory"
                contentFit="cover"
                source={{
                  uri: `${API_URL}${detail.image_url}`,
                  headers: { Authorization: `Bearer ${accessToken}` },
                }}
                style={styles.photo}
              />
            </View>
          ) : null}
        </View>

        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}

        <ScrollView
          ref={scrollRef}
          style={styles.transcript}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          onContentSizeChange={() =>
            scrollRef.current?.scrollToEnd({ animated: false })
          }
          contentContainerStyle={styles.transcriptContent}
        >
          {loading ? (
            <View accessibilityLiveRegion="polite" style={styles.loading}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.loadingText}>Opening conversation</Text>
            </View>
          ) : (
            detail?.messages.map((message) => {
              const fromUser = message.role === "user";
              return (
                <View
                  key={message.id}
                  accessibilityLabel={`${fromUser ? "You" : "AskSight"}: ${message.content}`}
                  style={[
                    styles.bubble,
                    fromUser ? styles.userBubble : styles.answerBubble,
                  ]}
                >
                  <Text
                    style={[
                      styles.role,
                      fromUser ? styles.userRole : styles.answerRole,
                    ]}
                  >
                    {fromUser ? "You" : "AskSight"}
                  </Text>
                  <View style={styles.answerRow}>
                    <Text style={styles.message}>{message.content}</Text>
                    {!fromUser ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Listen to this answer"
                        accessibilityState={{ busy: speakingId === message.id }}
                        disabled={speakingId !== null}
                        onPress={() => void listen(message)}
                        style={({ pressed }) => [
                          styles.listenButton,
                          pressed && styles.pressed,
                          speakingId !== null && styles.disabled,
                        ]}
                      >
                        <Ionicons
                          name="volume-high"
                          size={22}
                          color={colors.primary}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </ScrollView>

        <View
          style={[
            styles.composer,
            { paddingBottom: Math.max(insets.bottom, spacing.sm) },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              voice.recording ? "Stop recording follow-up" : "Say a follow-up"
            }
            accessibilityHint={
              voice.recording
                ? "Tap when you finish speaking"
                : "Tap, then speak your follow-up"
            }
            accessibilityState={{
              busy: voice.busy,
              disabled: sending || loading,
            }}
            disabled={sending || loading}
            onPress={() => void speakQuestion()}
            style={({ pressed }) => [
              styles.iconButton,
              voice.recording && styles.recording,
              pressed && styles.pressed,
              (sending || loading) && styles.disabled,
            ]}
          >
            {voice.busy ? (
              <ActivityIndicator color={colors.primary} size="small" />
            ) : (
              <Ionicons
                name={voice.recording ? "stop-circle" : "mic"}
                size={26}
                color={colors.primary}
              />
            )}
          </Pressable>
          <TextInput
            accessibilityLabel="Your follow-up question"
            value={question}
            onChangeText={setQuestion}
            placeholder="Ask a follow-up…"
            placeholderTextColor={colors.muted}
            multiline
            maxLength={500}
            editable={!sending && !loading}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send follow-up"
            accessibilityState={{
              busy: sending,
              disabled: !question.trim() || sending || loading || !detail,
            }}
            disabled={!question.trim() || sending || loading || !detail}
            onPress={() => void send()}
            style={({ pressed }) => [
              styles.sendButton,
              pressed && styles.pressed,
              (!question.trim() || sending || loading || !detail) &&
                styles.disabled,
            ]}
          >
            {sending ? (
              <ActivityIndicator color={colors.white} size="small" />
            ) : (
              <Ionicons name="send" size={22} color={colors.white} />
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  backButton: {
    width: 48,
    height: 48,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  headerText: { flex: 1, gap: 2 },
  title: { color: colors.ink, fontSize: 20, lineHeight: 26, fontWeight: "800" },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  photoFrame: {
    width: 72,
    height: 72,
    flexShrink: 0,
    overflow: "hidden",
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  photo: { width: "100%", height: "100%" },
  error: {
    marginHorizontal: spacing.xl,
    marginTop: spacing.sm,
    color: colors.error,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
  },
  transcript: { flex: 1 },
  transcriptContent: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  },
  loadingText: { color: colors.muted, fontSize: 17, fontWeight: "700" },
  bubble: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: spacing.xs,
  },
  userBubble: {
    alignSelf: "flex-end",
    maxWidth: "80%",
    backgroundColor: colors.accentSoft,
  },
  answerBubble: { alignSelf: "flex-start", maxWidth: "85%" },
  role: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  userRole: { color: colors.primary },
  answerRole: { color: colors.muted },
  answerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minWidth: 0,
  },
  message: {
    flexShrink: 1,
    minWidth: 0,
    color: colors.ink,
    fontSize: 17,
    lineHeight: 24,
  },
  listenButton: {
    width: 44,
    height: 44,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted,
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  iconButton: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
  },
  recording: { backgroundColor: colors.errorSoft },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 120,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    color: colors.ink,
    fontSize: 18,
    lineHeight: 24,
    backgroundColor: colors.canvas,
  },
  sendButton: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.primary,
  },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.5 },
});
