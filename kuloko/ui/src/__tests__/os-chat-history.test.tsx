import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChatHistorySheet } from "@/components/chat/ChatHistorySheet";
import { groupConversationsByTimeframe } from "@/lib/chat/conversationGroups";

const now = new Date("2026-09-17T18:00:00");

describe("conversation timeframe groups", () => {
  it("buckets Today / This Week / Older and hides empty groups", () => {
    const groups = groupConversationsByTimeframe(
      [
        { id: "t", title: "Today chat", updatedAt: "2026-09-17T12:00:00" },
        { id: "w", title: "Week chat", updatedAt: "2026-09-15T12:00:00" },
        { id: "o", title: "Old chat", updatedAt: "2026-07-01T12:00:00" }
      ],
      now
    );
    expect(groups.map((g) => g.key)).toEqual(["today", "week", "older"]);
    expect(groups.find((g) => g.key === "month")).toBeUndefined();
  });
});

describe("ChatHistorySheet", () => {
  const chats = [
    { id: "t", title: "Today chat", updatedAt: "2026-09-17T12:00:00" },
    { id: "o", title: "Old chat", updatedAt: "2026-07-01T12:00:00" }
  ];

  it("keeps history closed until opened, then is a dialog not a sidebar", () => {
    render(
      <ChatHistorySheet
        conversations={chats}
        activeId="t"
        loading={false}
        now={now}
        onSelect={() => {}}
        onRename={() => {}}
      />
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const dialog = screen.getByRole("dialog", { name: "Conversations" });
    expect(dialog).toBeTruthy();
    expect(dialog.className).toContain("k-os-sheet");
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Older")).toBeTruthy();
    expect(document.querySelector(".leftRail")).toBeNull();
  });

  it("selects a conversation and closes the sheet", () => {
    const onSelect = vi.fn();
    render(
      <ChatHistorySheet
        conversations={chats}
        activeId="t"
        loading={false}
        now={now}
        onSelect={onSelect}
        onRename={() => {}}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    fireEvent.click(screen.getByRole("button", { name: "Old chat" }));
    expect(onSelect).toHaveBeenCalledWith("o");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renames from the sheet", () => {
    const onRename = vi.fn();
    render(
      <ChatHistorySheet
        conversations={chats}
        activeId="t"
        loading={false}
        now={now}
        onSelect={() => {}}
        onRename={onRename}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    fireEvent.change(screen.getByLabelText("Rename conversation"), {
      target: { value: "Renamed today" }
    });
    fireEvent.blur(screen.getByLabelText("Rename conversation"));
    expect(onRename).toHaveBeenCalledWith("t", "Renamed today");
  });

  it("closes on Escape", () => {
    render(
      <ChatHistorySheet
        conversations={chats}
        activeId="t"
        loading={false}
        now={now}
        onSelect={() => {}}
        onRename={() => {}}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
