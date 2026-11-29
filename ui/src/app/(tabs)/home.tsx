import Ionicons from "@expo/vector-icons/Ionicons";
import {
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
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
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { scheduleReminderNotification } from "@/lib/notifications";
import { useSpeech } from "@/lib/useSpeech";
import { cardShadow, colors, radius, spacing, tabBarSpace } from "@/theme";

function getImageType(asset: ImagePicker.ImagePickerAsset) {
  if (asset.mimeType) return asset.mimeType;
  return asset.uri.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
}

const QUICK_MODES: { value: api.AskMode; label: string }[] = [
  { value: "describe", label: "Describe" },
  { value: "read_text", label: "Read text" },
  { value: "find_object", label: "Find object" },
  { value: "read_label", label: "Read label" },
  { value: "custom", label: "Custom" },
];

export default function HomeScreen() {
  const { withAuth } = useAuth();
  const insets = useSafeAreaInsets();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder);
  const [photo, setPhoto] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [imageId, setImageId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState<api.AskMode>("custom");
  const [answer, setAnswer] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [thread, setThread] = useState<
    { id: string; role: "user" | "assistant"; content: string }[]
  >([]);
  const [pendingReminder, setPendingReminder] =
    useState<api.ReminderParseResponse | null>(null);
  const [busy, setBusy] = useState<"upload" | "transcribe" | "ask" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [confirmRemovePhoto, setConfirmRemovePhoto] = useState(false);
  const [recordingTarget, setRecordingTarget] = useState(false);
  const needsInput = mode === "custom" || mode === "find_object";
  const speech = useSpeech(withAuth);
  const { cancel: cancelSpeech } = speech;

  useFocusEffect(
    useCallback(() => {
      return () => cancelSpeech();
    }, [cancelSpeech]),
  );

  async function acceptPhoto(asset: ImagePicker.ImagePickerAsset) {
    speech.cancel();
    setConfirmRemovePhoto(false);
    if (imageId && !answer) {
      try {
        await withAuth((token) => api.deleteImage(token, imageId));
      } catch {
        // Replacing a photo should still work if best-effort cleanup fails.
      }
    }
    setPhoto(asset);
    setImageId(null);
    setQuestion("");
    setAnswer(null);
    setConversationId(null);
    setThread([]);
    setPendingReminder(null);
    setError(null);
    setBusy("upload");

    const extension = asset.fileName?.split(".").pop()?.toLowerCase();
    const name = asset.fileName ?? `asksight-photo.${extension || "jpg"}`;

    try {
      const uploaded = await withAuth((token) =>
        api.uploadImage(token, {
          uri: asset.uri,
          name,
          type: getImageType(asset),
        }),
      );
      setImageId(uploaded.id);
    } catch (cause) {
      await reportError(
        cause instanceof Error ? cause.message : "Photo upload failed.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function takePhoto() {
    setError(null);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        await reportError("Allow camera access to take a photo.");
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: 0.9,
      });
      if (!result.canceled) await acceptPhoto(result.assets[0]);
    } catch (cause) {
      await reportError(
        cause instanceof Error ? cause.message : "Could not open camera.",
      );
    }
  }

  async function choosePhoto() {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.9,
      });
      if (!result.canceled) await acceptPhoto(result.assets[0]);
    } catch (cause) {
      await reportError(
        cause instanceof Error ? cause.message : "Could not open photos.",
      );
    }
  }

  function requestRemovePhoto() {
    setConfirmRemovePhoto(true);
  }

  async function removePhoto() {
    speech.cancel();
    if (imageId && !answer) {
      try {
        await withAuth((token) => api.deleteImage(token, imageId));
      } catch {
        // Best-effort cleanup; removing the photo should still work.
      }
    }
    setPhoto(null);
    setImageId(null);
    setQuestion("");
    setAnswer(null);
    setConversationId(null);
    setThread([]);
    setPendingReminder(null);
    setError(null);
    setConfirmRemovePhoto(false);
  }

  function selectMode(next: api.AskMode) {
    if (next === mode) return;
    setMode(next);
    setAnswer(null);
    setConversationId(null);
    setThread([]);
    setPendingReminder(null);
    setError(null);
    if (next !== "custom") setQuestion("");
  }

  async function recordQuestion(target = false) {
    if (recorderState.isRecording) {
      const targetMode = recordingTarget;
      setBusy("transcribe");
      setError(null);
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) throw new Error("No recording was saved. Please try again.");
        const extension = uri.split(".").pop()?.split("?")[0] ?? "m4a";
        const type = extension === "webm" ? "audio/webm" : "audio/mp4";
        const result = await withAuth((token) =>
          api.transcribeAudio(token, {
            uri,
            name: `${targetMode ? "target" : "question"}.${extension}`,
            type,
          }),
        );
        setQuestion(result.transcript);
        setMode(targetMode ? "find_object" : "custom");
      } catch (cause) {
        await reportError(
          cause instanceof Error ? cause.message : "Could not hear that.",
        );
      } finally {
        setBusy(null);
        setRecordingTarget(false);
        try {
          await setAudioModeAsync({ allowsRecording: false });
        } catch {
          // Audio mode cleanup should not hide a transcription result.
        }
      }
      return;
    }

    if (!imageId) {
      await reportError("Choose a photo first.");
      return;
    }
    setError(null);
    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        await reportError("Allow microphone access to speak your question.");
        return;
      }
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
      });
      await recorder.prepareToRecordAsync();
      setRecordingTarget(target);
      recorder.record();
    } catch (cause) {
      setRecordingTarget(false);
      await reportError(
        cause instanceof Error ? cause.message : "Could not start recording.",
      );
    }
  }

  async function confirmPendingReminder() {
    if (!pendingReminder?.draft) return;
    setBusy("ask");
    setError(null);
    try {
      const { draft } = pendingReminder;
      const created = await withAuth((token) =>
        api.createReminder(token, {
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
      setPendingReminder(null);
      setQuestion("");
      const savedMsg = `Saved reminder: ${draft.title}`;
      setAnswer(savedMsg);
      await speech.play(savedMsg);
    } catch (cause) {
      await reportError(
        cause instanceof Error ? cause.message : "Could not save reminder.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function askQuestion() {
    const trimmed = question.trim();
    if (pendingReminder?.draft && trimmed) {
      if (/^(yes|confirm|save|ok|okay|do it)\b/i.test(trimmed)) {
        await confirmPendingReminder();
        return;
      }
      if (/^(no|cancel|nevermind|never mind|stop)\b/i.test(trimmed)) {
        setPendingReminder(null);
        setQuestion("");
        return;
      }
    }

    const looksLikeReminder =
      /^\s*(remind me|set a reminder|don't let me forget|remember to|note down|schedule|add .+ to my|to-?do:|mark .+ (?:done|completed)|delete .+ reminder)/i.test(
        trimmed,
      );

    if (looksLikeReminder && trimmed) {
      setBusy("ask");
      setError(null);
      setPendingReminder(null);
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const parsed = await withAuth((token) =>
          api.parseReminder(token, { text: trimmed, timezone: tz }),
        );
        setPendingReminder(parsed);
        await speech.play(
          parsed.clarification_question ?? parsed.confirmation_text,
        );
      } catch (cause) {
        await reportError(
          cause instanceof Error ? cause.message : "Could not parse reminder.",
        );
      } finally {
        setBusy(null);
      }
      return;
    }

    if (
      !imageId ||
      !photo ||
      busy ||
      recorderState.isRecording ||
      (needsInput && !trimmed)
    )
      return;
    setBusy("ask");
    setError(null);
    setAnswer(null);
    setPendingReminder(null);
    try {
      const result = await withAuth((token) =>
        api.ask(token, {
          image_id: imageId,
          mode,
          question: needsInput ? trimmed : undefined,
          conversation_id: conversationId,
        }),
      );
      if (result.conversation_id) {
        setConversationId(result.conversation_id);
      }
      const userText = needsInput ? trimmed : mode;
      setThread((prev) => [
        ...prev,
        { id: `${result.entry_id}-u`, role: "user", content: userText },
        { id: `${result.entry_id}-a`, role: "assistant", content: result.answer },
      ]);
      if (needsInput) setQuestion("");
      setAnswer(result.answer);
      await speech.play(result.answer);
    } catch (cause) {
      const message =
        cause instanceof ApiError && cause.status === 503
          ? "AskSight is not ready. Try again soon."
          : cause instanceof ApiError && cause.status === 0
            ? "We couldn't connect. Check your connection and try again."
            : cause instanceof Error
              ? cause.message
              : "Could not get an answer.";
      await reportError(message);
    } finally {
      setBusy(null);
    }
  }

  async function reportError(message: string) {
    setError(message);
    try {
      await speech.play(message);
    } catch {
      // The visible alert already explains the failure.
    }
  }

  async function listenToAnswer() {
    if (!answer || busy) return;
    try {
      await speech.play(answer);
    } catch {
      setError("Could not play the answer.");
    }
  }

  const isRecording = recorderState.isRecording;
  const canAsk =
    Boolean(imageId) &&
    busy === null &&
    !isRecording &&
    !confirmRemovePhoto &&
    (!needsInput || Boolean(question.trim()));
  const voiceDisabled =
    !imageId || busy !== null || recordingTarget || confirmRemovePhoto;
  const modeDisabled = busy !== null || isRecording || confirmRemovePhoto;
  const targetDisabled =
    !imageId ||
    busy !== null ||
    (isRecording && !recordingTarget) ||
    confirmRemovePhoto;
  const speechLabel = speech.playing
    ? "Pause the answer"
    : speech.paused
      ? "Resume the answer"
      : "Listen to the answer again";
  const speechText = speech.playing
    ? "Pause"
    : speech.paused
      ? "Resume"
      : "Listen again";
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.scroll,
            { paddingBottom: tabBarSpace + insets.bottom + spacing.xxl },
          ]}
        >
          <View style={styles.content}>
            {!photo ? (
              <View style={styles.main}>
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={styles.hero}
                >
                  <Text style={styles.heroEmoji}>👀</Text>
                </View>
                <Text accessibilityRole="header" style={styles.title}>
                  What do you see?
                </Text>

                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Take a photo"
                    onPress={takePhoto}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      pressed && styles.primaryButtonPressed,
                    ]}
                  >
                    <Ionicons name="camera" size={26} color={colors.white} />
                    <Text style={[styles.primaryButtonText]}>Take a photo</Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Choose a photo from your library"
                    onPress={choosePhoto}
                    style={({ pressed }) => [
                      styles.linkButton,
                      pressed && styles.linkButtonPressed,
                    ]}
                  >
                    <Ionicons
                      name="images-outline"
                      size={26}
                      color={colors.primary}
                    />
                    <Text style={[styles.linkButtonText]}>
                      Choose from library
                    </Text>
                  </Pressable>
                </View>

                {error ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {error}
                  </Text>
                ) : null}
              </View>
            ) : (
              <View style={styles.workflow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Back to home"
                  accessibilityState={{
                    disabled: busy !== null || isRecording,
                  }}
                  disabled={busy !== null || isRecording}
                  onPress={removePhoto}
                  style={({ pressed }) => [
                    styles.backButton,
                    pressed && styles.backButtonPressed,
                    (busy !== null || isRecording) && styles.disabled,
                  ]}
                >
                  <Ionicons
                    name="arrow-back"
                    size={26}
                    color={colors.primary}
                  />
                  <Text style={[styles.backButtonText]}>Back to home</Text>
                </Pressable>

                <View style={styles.previewWrap}>
                  <Image source={{ uri: photo.uri }} style={styles.preview} />
                  {busy === "upload" ? (
                    <View style={styles.uploadOverlay}>
                      <ActivityIndicator color={colors.white} />
                    </View>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Remove photo"
                    disabled={busy !== null || isRecording}
                    onPress={requestRemovePhoto}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.removePhoto,
                      pressed && styles.pressed,
                      (busy !== null || isRecording) && styles.disabled,
                    ]}
                  >
                    <Ionicons name="close" size={20} color={colors.white} />
                  </Pressable>
                </View>

                {confirmRemovePhoto ? (
                  <View
                    accessibilityLiveRegion="assertive"
                    style={[styles.removeConfirm]}
                  >
                    <Text
                      accessibilityRole="header"
                      style={[styles.removeConfirmTitle]}
                    >
                      Remove this photo?
                    </Text>
                    <Text style={[styles.removeConfirmHint]}>
                      Saved answers stay in your history.
                    </Text>
                    <View style={styles.removeConfirmActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Keep photo"
                        onPress={() => setConfirmRemovePhoto(false)}
                        style={({ pressed }) => [
                          styles.keepPhotoButton,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.keepPhotoText]}>Keep photo</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Confirm remove photo"
                        onPress={removePhoto}
                        style={({ pressed }) => [
                          styles.confirmRemoveButton,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.confirmRemoveText]}>
                          Remove photo
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    recordingTarget
                      ? "Stop recording object name"
                      : isRecording
                        ? "Stop recording"
                        : "Ask by voice"
                  }
                  accessibilityHint={
                    isRecording
                      ? "Tap to finish your spoken question"
                      : "Tap, then speak your question"
                  }
                  accessibilityState={{
                    busy: busy === "transcribe",
                    disabled: voiceDisabled,
                  }}
                  disabled={voiceDisabled}
                  onPress={() => recordQuestion()}
                  style={({ pressed }) => [
                    styles.voiceButton,
                    isRecording && styles.voiceButtonRecording,
                    pressed && styles.voiceButtonPressed,
                    voiceDisabled && styles.disabled,
                  ]}
                >
                  {busy === "transcribe" ? (
                    <ActivityIndicator color={colors.white} size="large" />
                  ) : (
                    <Ionicons
                      name={isRecording ? "stop-circle" : "mic"}
                      size={38}
                      color={colors.white}
                    />
                  )}
                  <View style={styles.voiceButtonCopy}>
                    <Text style={[styles.voiceButtonTitle]}>
                      {busy === "transcribe"
                        ? "Transcribing…"
                        : isRecording
                          ? "Stop recording"
                          : "Ask by voice"}
                    </Text>
                    <Text style={[styles.voiceButtonHint]}>
                      {isRecording
                        ? "Tap when you finish speaking"
                        : "Tap and speak your question"}
                    </Text>
                  </View>
                </Pressable>

                <ScrollView
                  horizontal
                  accessibilityLabel="Quick actions"
                  showsHorizontalScrollIndicator={false}
                  style={styles.modeRow}
                  contentContainerStyle={styles.modeRowContent}
                >
                  {QUICK_MODES.map((item) => {
                    const selected = mode === item.value;
                    return (
                      <Pressable
                        key={item.value}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.label} mode`}
                        accessibilityState={{
                          selected,
                          disabled: modeDisabled,
                        }}
                        disabled={modeDisabled}
                        onPress={() => selectMode(item.value)}
                        style={({ pressed }) => [
                          styles.modeChip,
                          selected && styles.modeChipSelected,
                          pressed && styles.modeChipPressed,
                          modeDisabled && styles.disabled,
                        ]}
                      >
                        <Text
                          style={[
                            styles.modeChipText,
                            selected && styles.modeChipTextSelected,
                          ]}
                        >
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                {needsInput ? (
                  <View
                    style={[
                      styles.inputRow,
                      mode === "find_object" && styles.inputRowCompact,
                    ]}
                  >
                    <TextInput
                      accessibilityLabel={
                        mode === "find_object"
                          ? "Object to find"
                          : "Your question"
                      }
                      value={question}
                      onChangeText={setQuestion}
                      placeholder={
                        mode === "find_object"
                          ? "What should I look for?"
                          : "Or type a question…"
                      }
                      placeholderTextColor={colors.muted}
                      multiline
                      maxLength={500}
                      editable={
                        busy === null && !isRecording && !confirmRemovePhoto
                      }
                      style={[
                        styles.input,
                        mode === "find_object" && styles.inputCompact,
                      ]}
                    />
                  </View>
                ) : null}

                {mode === "find_object" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      recordingTarget
                        ? "Stop recording object name"
                        : "Say the object name"
                    }
                    accessibilityHint={
                      recordingTarget
                        ? "Tap when you finish speaking"
                        : "Tap, then say what to look for"
                    }
                    accessibilityState={{
                      busy: busy === "transcribe" && recordingTarget,
                      disabled: targetDisabled,
                    }}
                    disabled={targetDisabled}
                    onPress={() => recordQuestion(true)}
                    style={({ pressed }) => [
                      styles.voiceTargetButton,
                      pressed && styles.pressed,
                      targetDisabled && styles.disabled,
                    ]}
                  >
                    {busy === "transcribe" && recordingTarget ? (
                      <ActivityIndicator color={colors.primary} size="small" />
                    ) : (
                      <Ionicons
                        name={recordingTarget ? "stop-circle" : "mic"}
                        size={24}
                        color={colors.primary}
                      />
                    )}
                    <Text style={[styles.voiceTargetText]}>
                      {recordingTarget
                        ? "Stop recording object name"
                        : "Say the object name"}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Ask AskSight"
                  accessibilityHint="Get an answer spoken aloud"
                  accessibilityState={{
                    busy: busy === "ask",
                    disabled: !canAsk,
                  }}
                  disabled={!canAsk}
                  onPress={askQuestion}
                  style={({ pressed }) => [
                    styles.askButton,
                    pressed && styles.askButtonPressed,
                    !canAsk && styles.disabled,
                  ]}
                >
                  {busy === "ask" ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Text style={[styles.askText]}>Get answer</Text>
                  )}
                </Pressable>

                {error ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {error}
                  </Text>
                ) : null}

                {thread.length > 0 ? (
                  <View style={{ gap: 8, marginBottom: 10 }}>
                    {thread.map((msg) => (
                      <View
                        key={msg.id}
                        style={{
                          padding: 12,
                          borderRadius: 14,
                          backgroundColor:
                            msg.role === "user"
                              ? colors.accentSoft
                              : colors.surface,
                          borderWidth: 1,
                          borderColor: colors.border,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "800",
                            color: colors.muted,
                            textTransform: "uppercase",
                            marginBottom: 2,
                          }}
                        >
                          {msg.role === "user" ? "You" : "AskSight"}
                        </Text>
                        <Text style={{ fontSize: 15, color: colors.ink }}>
                          {msg.content}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {pendingReminder ? (
                  <View
                    accessibilityLiveRegion="polite"
                    style={styles.answerCard}
                  >
                    <Text style={{ fontSize: 13, fontWeight: "800", color: colors.primary, textTransform: "uppercase" }}>
                      Confirm Reminder
                    </Text>
                    <Text style={{ fontSize: 17, fontWeight: "700", color: colors.ink, marginTop: 4 }}>
                      {pendingReminder.clarification_question ??
                        pendingReminder.confirmation_text}
                    </Text>
                    {pendingReminder.draft ? (
                      <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
                        <Pressable
                          onPress={() => void confirmPendingReminder()}
                          disabled={busy === "ask"}
                          accessibilityRole="button"
                          accessibilityLabel="Confirm reminder"
                          style={{
                            flex: 1,
                            height: 48,
                            borderRadius: 14,
                            backgroundColor: colors.primary,
                            justifyContent: "center",
                            alignItems: "center",
                          }}
                        >
                          <Text style={{ fontWeight: "800", color: colors.surface, fontSize: 16 }}>
                            Confirm
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => setPendingReminder(null)}
                          accessibilityRole="button"
                          accessibilityLabel="Cancel reminder"
                          style={{
                            paddingHorizontal: 16,
                            height: 48,
                            borderRadius: 14,
                            justifyContent: "center",
                            alignItems: "center",
                            borderWidth: 1,
                            borderColor: colors.border,
                          }}
                        >
                          <Text style={{ fontWeight: "700", color: colors.ink }}>
                            Cancel
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                ) : null}

                {answer ? (
                  <View
                    accessibilityLiveRegion="polite"
                    style={[styles.answerCard]}
                  >
                    <View style={styles.answerIcon}>
                      <Ionicons
                        name="volume-high"
                        size={34}
                        color={colors.primary}
                      />
                    </View>
                    <Text
                      accessibilityRole="header"
                      style={[styles.answerTitle]}
                    >
                      {speech.loading
                        ? "Preparing your spoken answer"
                        : speech.playing
                          ? "Playing your answer"
                          : speech.paused
                            ? "Answer paused"
                            : "Answer ready"}
                    </Text>
                    <Text accessibilityRole="text" style={[styles.answerBody]}>
                      {answer}
                    </Text>
                    <View style={styles.answerActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={speechLabel}
                        accessibilityState={{ busy: speech.loading }}
                        disabled={speech.loading}
                        onPress={
                          speech.playing || speech.paused
                            ? speech.toggle
                            : listenToAnswer
                        }
                        style={({ pressed }) => [
                          styles.listenButton,
                          pressed && styles.listenButtonPressed,
                          speech.loading && styles.disabled,
                        ]}
                      >
                        {speech.loading ? (
                          <ActivityIndicator
                            color={colors.white}
                            size="small"
                          />
                        ) : (
                          <Ionicons
                            name={speech.playing ? "pause" : "play"}
                            size={24}
                            color={colors.white}
                          />
                        )}
                        <Text style={[styles.listenButtonText]}>
                          {speechText}
                        </Text>
                      </Pressable>
                      {speech.loading || speech.active || speech.playing ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Stop the answer"
                          onPress={speech.stop}
                          style={({ pressed }) => [
                            styles.stopButton,
                            pressed && styles.stopButtonPressed,
                          ]}
                        >
                          <Ionicons name="stop" size={22} color={colors.ink} />
                          <Text style={styles.stopButtonText}>Stop</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  flex: {
    flex: 1,
  },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.sm,
  },
  content: {
    flex: 1,
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
  },
  main: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: spacing.huge,
  },
  hero: {
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xl,
  },
  heroEmoji: {
    fontSize: 70,
    lineHeight: 84,
  },
  title: {
    color: colors.ink,
    fontSize: 30,
    lineHeight: 38,
    fontWeight: "800",
    letterSpacing: -0.6,
    textAlign: "center",
    marginBottom: spacing.xxxl,
  },
  actions: {
    width: "100%",
    gap: spacing.sm,
  },
  primaryButton: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  primaryButtonPressed: {
    backgroundColor: colors.primaryPressed,
  },
  primaryButtonText: {
    color: colors.white,
    fontSize: 21,
    lineHeight: 28,
    fontWeight: "800",
  },
  linkButton: {
    minHeight: 60,
    flexDirection: "row",
    gap: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xxl,
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
  },
  linkButtonPressed: {
    backgroundColor: colors.accentSoft,
  },
  linkButtonText: {
    color: colors.primary,
    fontSize: 19,
    lineHeight: 26,
    fontWeight: "800",
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.45,
  },
  error: {
    color: colors.error,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
    marginTop: spacing.lg,
  },
  workflow: {
    gap: spacing.lg,
    paddingTop: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  backButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  backButtonPressed: {
    backgroundColor: colors.accentSoft,
  },
  backButtonText: {
    color: colors.primary,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "800",
  },
  previewWrap: {
    borderRadius: radius.xl,
    backgroundColor: colors.surfaceMuted,
  },
  preview: {
    width: "100%",
    height: 300,
    borderRadius: radius.xl,
    backgroundColor: colors.surfaceMuted,
  },
  uploadOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: radius.xl,
    backgroundColor: "rgba(28, 36, 22, 0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  removePhoto: {
    position: "absolute",
    top: spacing.sm,
    right: spacing.sm,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(28, 36, 22, 0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  modeRow: {
    marginTop: spacing.sm,
  },
  modeRowContent: {
    gap: spacing.sm,
    paddingRight: spacing.sm,
  },
  modeChip: {
    minHeight: 60,
    paddingHorizontal: spacing.xl,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  modeChipSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  modeChipPressed: {
    opacity: 0.7,
  },
  modeChipText: {
    color: colors.primary,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  modeChipTextSelected: {
    color: colors.white,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs,
    borderRadius: radius.xl,
    backgroundColor: colors.surfaceMuted,
  },
  inputRowCompact: {
    paddingVertical: spacing.xs,
  },
  input: {
    flex: 1,
    minHeight: 100,
    paddingVertical: spacing.md,
    color: colors.ink,
    fontSize: 18,
    lineHeight: 26,
    textAlignVertical: "top",
  },
  inputCompact: {
    minHeight: 56,
    lineHeight: 24,
  },
  voiceButton: {
    minHeight: 88,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.xl,
    backgroundColor: colors.primary,
  },
  voiceButtonRecording: {
    backgroundColor: colors.error,
  },
  voiceButtonPressed: {
    opacity: 0.85,
  },
  voiceButtonCopy: {
    flex: 1,
  },
  voiceButtonTitle: {
    color: colors.white,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  voiceButtonHint: {
    color: "#F4F2E9",
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
  },
  askButton: {
    minHeight: 64,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  askButtonPressed: {
    backgroundColor: colors.primaryPressed,
  },
  askText: {
    color: colors.white,
    fontSize: 21,
    lineHeight: 28,
    fontWeight: "800",
  },
  answerCard: {
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.xl,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    ...cardShadow,
  },
  answerIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accentSoft,
  },
  answerTitle: {
    color: colors.ink,
    fontSize: 20,
    lineHeight: 27,
    fontWeight: "800",
    textAlign: "center",
  },
  answerBody: {
    width: "100%",
    color: colors.ink,
    fontSize: 20,
    lineHeight: 29,
    fontWeight: "600",
  },
  answerActions: {
    width: "100%",
    flexDirection: "row",
    gap: spacing.sm,
  },
  listenButton: {
    flex: 1,
    minHeight: 58,
    flexDirection: "row",
    gap: spacing.sm,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  listenButtonPressed: {
    backgroundColor: colors.primaryPressed,
  },
  listenButtonText: {
    color: colors.white,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "800",
  },
  stopButton: {
    minWidth: 110,
    minHeight: 58,
    flexDirection: "row",
    gap: spacing.xs,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  stopButtonPressed: {
    opacity: 0.7,
  },
  stopButtonText: {
    color: colors.ink,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "800",
  },
  removeConfirm: {
    gap: spacing.sm,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  removeConfirmTitle: {
    color: colors.ink,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "800",
  },
  removeConfirmHint: {
    color: colors.muted,
    fontSize: 16,
    lineHeight: 22,
  },
  removeConfirmActions: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  keepPhotoButton: {
    flex: 1,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  keepPhotoText: {
    color: colors.primary,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "800",
  },
  confirmRemoveButton: {
    flex: 1,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.error,
  },
  confirmRemoveText: {
    color: colors.white,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "800",
  },
  voiceTargetButton: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  voiceTargetText: {
    color: colors.primary,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "800",
  },
});
