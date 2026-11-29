import {
  AudioModule,
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { useCallback, useState } from "react";

import * as api from "./api";

type WithAuth = <T>(operation: (token: string) => Promise<T>) => Promise<T>;

/** Records a spoken question and returns its transcript, or null on failure. */
export function useVoiceQuestion(
  withAuth: WithAuth,
  onError: (message: string) => void | Promise<void>,
) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const state = useAudioRecorderState(recorder);
  const [busy, setBusy] = useState(false);
  const [targeting, setTargeting] = useState(false);

  const toggle = useCallback(
    async (target = false): Promise<string | null> => {
      if (state.isRecording) {
        setBusy(true);
        const wasTarget = targeting;
        setTargeting(false);
        try {
          await recorder.stop();
          const uri = recorder.uri;
          if (!uri)
            throw new Error("No recording was saved. Please try again.");
          const extension = uri.split(".").pop()?.split("?")[0] ?? "m4a";
          const type = extension === "webm" ? "audio/webm" : "audio/mp4";
          const result = await withAuth((token) =>
            api.transcribeAudio(token, {
              uri,
              name: `${wasTarget ? "target" : "question"}.${extension}`,
              type,
            }),
          );
          return result.transcript;
        } catch (cause) {
          await onError(
            cause instanceof Error ? cause.message : "Could not hear that.",
          );
          return null;
        } finally {
          setBusy(false);
          try {
            await setAudioModeAsync({ allowsRecording: false });
          } catch {
            // Audio mode cleanup should not hide a transcription result.
          }
        }
      }

      try {
        const permission = await AudioModule.requestRecordingPermissionsAsync();
        if (!permission.granted) {
          await onError("Allow microphone access to speak your question.");
          return null;
        }
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: true,
        });
        await recorder.prepareToRecordAsync();
        setTargeting(target);
        recorder.record();
        return null;
      } catch (cause) {
        setTargeting(false);
        await onError(
          cause instanceof Error ? cause.message : "Could not start recording.",
        );
        return null;
      }
    },
    [onError, recorder, state.isRecording, targeting, withAuth],
  );

  const cancel = useCallback(() => {
    if (!state.isRecording) return;
    void recorder.stop().catch(() => {});
    setTargeting(false);
    void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
  }, [recorder, state.isRecording]);

  return { recording: state.isRecording, busy, targeting, toggle, cancel };
}
