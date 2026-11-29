import { fireEvent, render, waitFor } from "@testing-library/react-native";

import ConversationScreen from "@/app/conversation/[id]";
import { ask, conversation } from "@/lib/api";

const mockPlay = jest.fn(async () => {});

jest.mock("expo-router", () => {
  const { useEffect } = require("react");
  return {
    router: { back: jest.fn(), push: jest.fn() },
    useLocalSearchParams: () => ({ id: "conv/1" }),
    useFocusEffect: (callback: () => void | (() => void)) => {
      useEffect(callback, []);
    },
  };
});

jest.mock("@/lib/api", () => ({
  API_URL: "http://api",
  ask: jest.fn(),
  conversation: jest.fn(),
  conversations: jest.fn(),
}));

jest.mock("@/lib/auth", () => ({
  useAuth: () => ({
    accessToken: "token",
    withAuth: async (operation: (token: string) => Promise<unknown>) =>
      operation("token"),
  }),
}));

jest.mock("@/lib/useSpeech", () => ({
  useSpeech: () => ({ play: mockPlay, cancel: jest.fn() }),
}));

jest.mock("@/lib/useVoiceQuestion", () => ({
  useVoiceQuestion: () => ({
    recording: false,
    busy: false,
    targeting: false,
    toggle: jest.fn(),
    cancel: jest.fn(),
  }),
}));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

const detail = {
  id: "conv/1",
  image_id: "img/1",
  image_url: "/images/img/1",
  title: "Red car?",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  messages: [
    {
      id: "m1",
      role: "user" as const,
      content: "What is this?",
      model_version: null,
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "m2",
      role: "assistant" as const,
      content: "A red car.",
      model_version: "v1",
      created_at: "2026-01-01T00:00:00Z",
    },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  (conversation as jest.Mock).mockResolvedValue(detail);
  (ask as jest.Mock).mockResolvedValue({
    entry_id: "e2",
    conversation_id: "conv/1",
    answer: "It is parked on the right.",
    model_version: "v1",
    created_at: "2026-01-01T00:00:01Z",
  });
});

describe("ConversationScreen", () => {
  it("loads the conversation and shows its messages", async () => {
    const view = await render(<ConversationScreen />);

    await waitFor(() => expect(view.getByText("A red car.")).toBeTruthy());
    expect(conversation).toHaveBeenCalledWith("token", "conv/1");
    expect(view.getByText("What is this?")).toBeTruthy();
  });

  it("sends a follow-up with the conversation id and speaks the answer", async () => {
    const view = await render(<ConversationScreen />);
    await waitFor(() => expect(view.getByText("A red car.")).toBeTruthy());

    await fireEvent.changeText(
      view.getByLabelText("Your follow-up question"),
      "Is it moving?",
    );
    await fireEvent.press(view.getByLabelText("Send follow-up"));

    await waitFor(() =>
      expect(ask).toHaveBeenCalledWith("token", {
        image_id: "img/1",
        mode: "custom",
        question: "Is it moving?",
        conversation_id: "conv/1",
      }),
    );
    expect(view.getByText("It is parked on the right.")).toBeTruthy();
    expect(mockPlay).toHaveBeenCalledWith("It is parked on the right.");
  });
});
