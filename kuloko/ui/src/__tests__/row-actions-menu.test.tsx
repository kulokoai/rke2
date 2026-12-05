import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RowActionsMenu } from "@/components/ui/RowActionsMenu";

describe("RowActionsMenu", () => {
  const items = () => [
    { label: "Govern", onSelect: vi.fn(), title: "Edit governance" },
    { label: "Hold", onSelect: vi.fn(), disabled: true },
    { label: "Purge", onSelect: vi.fn(), danger: true, separated: true }
  ];

  it("opens, runs the chosen action once, and closes", () => {
    const list = items();
    render(<RowActionsMenu ariaLabel="Manage x.pdf" items={list} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage x.pdf" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Govern" }));
    expect(list[0].onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps a disabled action disabled, and marks the destructive one", () => {
    const list = items();
    render(<RowActionsMenu ariaLabel="Manage x.pdf" items={list} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage x.pdf" }));
    const hold = screen.getByRole("menuitem", { name: "Hold" }) as HTMLButtonElement;
    expect(hold.disabled).toBe(true);
    fireEvent.click(hold);
    expect(list[1].onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem", { name: "Purge" }).className).toContain("is-danger");
    expect(screen.getByRole("menuitem", { name: "Govern" }).getAttribute("title")).toBe("Edit governance");
  });

  it("closes on Escape and on an outside click", () => {
    render(<RowActionsMenu ariaLabel="Manage x.pdf" items={items()} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage x.pdf" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage x.pdf" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("renders nothing when the user may take no action", () => {
    const { container } = render(<RowActionsMenu ariaLabel="Manage x.pdf" items={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
