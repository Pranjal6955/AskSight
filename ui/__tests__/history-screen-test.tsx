import { fireEvent, render, waitFor } from "@testing-library/react-native";

import HistoryScreen from "@/app/(tabs)/history";
import {
  conversations,
  deleteConversation,
  deleteHistoryItem,
  history,
} from "@/lib/api";

jest.mock("expo-router", () => {
  const { useEffect } = require("react");
  return {
    router: { push: jest.fn() },
    useFocusEffect: (callback: () => void | (() => void)) => {
      useEffect(callback, []);
    },
  };
});

jest.mock("@/lib/api", () => ({
  API_URL: "http://api",
  history: jest.fn(),
  conversations: jest.fn(),
  deleteHistoryItem: jest.fn(),
  deleteConversation: jest.fn(),
}));

jest.mock("@/lib/auth", () => ({
  useAuth: () => ({
    accessToken: "token",
    withAuth: async (operation: (token: string) => Promise<unknown>) =>
      operation("token"),
  }),
}));

jest.mock("@/lib/useSpeech", () => ({
  useSpeech: () => ({
    play: jest.fn(),
    cancel: jest.fn(),
    loading: false,
    active: false,
    playing: false,
    stop: jest.fn(),
    toggle: jest.fn(),
  }),
}));

jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

const question = {
  id: "h1",
  question: "What is this?",
  answer: "A red square.",
  image_id: "img1",
  image_url: "/images/img1",
  model_version: "v1",
  created_at: "2026-01-01T00:00:00Z",
};

const chat = {
  id: "c1",
  image_id: "img2",
  image_url: "/images/img2",
  title: "What about the left?",
  last_message_at: "2026-02-01T00:00:00Z",
  message_count: 4,
};

beforeEach(() => {
  jest.clearAllMocks();
  (history as jest.Mock).mockResolvedValue({
    items: [question],
    next_cursor: null,
    has_more: false,
  });
  (conversations as jest.Mock).mockResolvedValue({
    items: [chat],
    next_cursor: null,
    has_more: false,
  });
  (deleteHistoryItem as jest.Mock).mockResolvedValue(undefined);
  (deleteConversation as jest.Mock).mockResolvedValue(undefined);
});

describe("HistoryScreen", () => {
  it("lists questions and conversations in one searchable, sortable list", async () => {
    const view = await render(<HistoryScreen />);
    await waitFor(() =>
      expect(view.getByText("What about the left?")).toBeTruthy(),
    );

    expect(view.getByText("What is this?")).toBeTruthy();
    expect(view.getByLabelText("Search history")).toBeTruthy();
    expect(view.getByLabelText("Sort oldest first")).toBeTruthy();
    expect(view.getByLabelText("Select history items")).toBeTruthy();

    const openOrder = () =>
      view
        .getAllByLabelText(/^(Open conversation|Open history item):/)
        .map((node) => node.props.accessibilityLabel);
    expect(openOrder()[0]).toBe("Open conversation: What about the left?");

    await fireEvent.press(view.getByLabelText("Sort oldest first"));
    expect(view.getByLabelText("Sort newest first")).toBeTruthy();
    expect(openOrder()[0]).toBe("Open history item: What is this?");

    await fireEvent.changeText(view.getByLabelText("Search history"), "left");
    expect(view.getByText("What about the left?")).toBeTruthy();
    expect(view.queryByText("What is this?")).toBeNull();
  });

  it("selects and bulk-deletes both questions and conversations", async () => {
    const view = await render(<HistoryScreen />);
    await waitFor(() =>
      expect(view.getByText("What about the left?")).toBeTruthy(),
    );

    await fireEvent.press(view.getByLabelText("Select history items"));
    await fireEvent.press(
      view.getByLabelText("Select history item: What is this?"),
    );
    await fireEvent.press(
      view.getByLabelText("Select history item: What about the left?"),
    );
    await fireEvent.press(view.getByLabelText("Delete 2 selected items"));
    await fireEvent.press(view.getByLabelText("Confirm bulk delete"));

    await waitFor(() =>
      expect(deleteHistoryItem).toHaveBeenCalledWith("token", "h1"),
    );
    expect(deleteConversation).toHaveBeenCalledWith("token", "c1");
  });

  it("does not bring back the single question after deleting its chat", async () => {
    (conversations as jest.Mock).mockResolvedValue({
      items: [{ ...chat, title: question.question }],
      next_cursor: null,
      has_more: false,
    });
    const view = await render(<HistoryScreen />);
    await waitFor(() =>
      expect(
        view.getByLabelText("Open conversation: What is this?"),
      ).toBeTruthy(),
    );
    expect(
      view.queryByLabelText("Open history item: What is this?"),
    ).toBeNull();

    await fireEvent.press(
      view.getByLabelText("Delete conversation: What is this?"),
    );
    await fireEvent.press(view.getByLabelText("Confirm delete conversation"));

    await waitFor(() =>
      expect(deleteConversation).toHaveBeenCalledWith("token", "c1"),
    );
    expect(deleteHistoryItem).not.toHaveBeenCalled();
    expect(
      view.queryByLabelText("Open conversation: What is this?"),
    ).toBeNull();
    expect(
      view.queryByLabelText("Open history item: What is this?"),
    ).toBeNull();
  });
});
