import {
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from "expo-audio";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import * as api from "@/lib/api";

type WithAuth = <T>(operation: (token: string) => Promise<T>) => Promise<T>;

export function useSpeech(withAuth: WithAuth) {
  const player = useAudioPlayer();
  const status = useAudioPlayerStatus(player);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const loadingToken = useRef(0);
  const activeRef = useRef(true);
  const tokenRef = useRef(0);
  const lastText = useRef("");
  const speechUrl = useRef<string | null>(null);

  const disposeSource = useCallback(() => {
    if (speechUrl.current) {
      URL.revokeObjectURL(speechUrl.current);
      speechUrl.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    tokenRef.current += 1;
    activeRef.current = false;
    if (loadingRef.current) {
      loadingRef.current = false;
      loadingToken.current = tokenRef.current;
      setLoading(false);
    }
    player.replace(null);
    disposeSource();
  }, [disposeSource, player]);

  const cancel = stop;

  useEffect(() => {
    activeRef.current = true;
    return cancel;
  }, [cancel]);

  const play = useCallback(
    async (text: string) => {
      if (loadingRef.current) return;
      cancel();
      activeRef.current = true;
      const token = tokenRef.current;
      lastText.current = text;
      loadingRef.current = true;
      loadingToken.current = token;
      setLoading(true);
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
        });
        if (!activeRef.current || token !== tokenRef.current) return;

        let source: string | { uri: string; headers: Record<string, string> };
        if (Platform.OS === "web") {
          const audio = await withAuth((authToken) =>
            api.synthesizeSpeech(authToken, text),
          );
          if (!activeRef.current || token !== tokenRef.current) return;
          speechUrl.current = URL.createObjectURL(
            new Blob([audio], { type: "audio/mpeg" }),
          );
          source = speechUrl.current;
        } else {
          // Native players can stream the response; no full-file download.
          const authToken = await withAuth(async (value) => value);
          if (!activeRef.current || token !== tokenRef.current) return;
          source = {
            uri: api.speechSourceUri(text),
            headers: { Authorization: `Bearer ${authToken}` },
          };
        }

        player.replace(source);
        player.play();
      } finally {
        if (token === loadingToken.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [cancel, player, withAuth],
  );

  const toggle = useCallback(() => {
    if (loadingRef.current) return;
    if (status.playing) {
      player.pause();
    } else if (status.isLoaded && !status.didJustFinish) {
      player.play();
    } else if (lastText.current) {
      void play(lastText.current);
    }
  }, [play, player, status.didJustFinish, status.isLoaded, status.playing]);

  return {
    play,
    toggle,
    stop,
    cancel,
    loading,
    playing: status.playing,
    paused: status.isLoaded && !status.playing && !status.didJustFinish,
    active: status.isLoaded && !status.didJustFinish,
  };
}
