import { act, renderHook } from "@testing-library/react-native";

import { useSpeech } from "@/lib/useSpeech";

const mockPlayer = {
  replace: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
};
const mockStatus = {
  playing: false,
  isLoaded: false,
  didJustFinish: false,
};

jest.mock("expo-audio", () => ({
  setAudioModeAsync: jest.fn(async () => {}),
  useAudioPlayer: () => mockPlayer,
  useAudioPlayerStatus: () => mockStatus,
}));

jest.mock("expo-file-system", () => {
  class MockFile {
    exists = true;
    name: string;
    constructor(_directory: unknown, name: string) {
      this.name = name;
    }
    get uri() {
      return `file://${this.name}`;
    }
    create() {}
    async write(_audio: ArrayBuffer) {}
    delete() {
      this.exists = false;
    }
  }
  return { File: MockFile, Paths: { cache: "cache" } };
});

jest.mock("@/lib/api", () => ({
  speechSourceUri: jest.fn((text: string) => `http://api/tts?text=${text}`),
  synthesizeSpeech: jest.fn(async () => new ArrayBuffer(8)),
}));

const withAuth = jest.fn(
  async (operation: (token: string) => Promise<ArrayBuffer>) =>
    operation("token"),
) as unknown as <T>(operation: (token: string) => Promise<T>) => Promise<T>;

describe("useSpeech", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(mockStatus, {
      playing: false,
      isLoaded: false,
      didJustFinish: false,
    });
  });

  it("plays and can pause, resume, and stop the same answer", async () => {
    const { result, rerender } = await renderHook(() => useSpeech(withAuth));

    await act(async () => {
      await result.current.play("answer");
    });
    expect(mockPlayer.replace).toHaveBeenCalledWith({
      uri: "http://api/tts?text=answer",
      headers: { Authorization: "Bearer token" },
    });
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);

    Object.assign(mockStatus, { playing: true, isLoaded: true });
    rerender(undefined);
    act(() => result.current.toggle());
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);

    Object.assign(mockStatus, { playing: false });
    rerender(undefined);
    act(() => result.current.toggle());
    expect(mockPlayer.play).toHaveBeenCalledTimes(2);

    act(() => result.current.stop());
    expect(mockPlayer.replace).toHaveBeenLastCalledWith(null);
  });
});
