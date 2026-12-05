/**
 * useStackedTable — narrow windows show admin tables as stacked rows, each
 * value labelled with its column header (kuloko-responsive.css reads
 * data-label). The labels must follow the header, skip full-width rows
 * (an edit form or expanded detail with colSpan), and skip empty headers.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { useStackedTable } from "@/lib/useStackedTable";

function Table({ withEditRow }: { withEditRow: boolean }) {
  const ref = useStackedTable();
  return (
    <table ref={ref} className="k-table k-table-stack k-stack-1180">
      <thead>
        <tr><th>User</th><th>Last login</th><th /></tr>
      </thead>
      <tbody>
        <tr><td>Cassie</td><td>Never</td><td><button type="button">Edit</button></td></tr>
        {withEditRow ? <tr><td colSpan={3}>edit form</td></tr> : null}
      </tbody>
    </table>
  );
}

describe("useStackedTable", () => {
  it("labels each cell with its column header", () => {
    const { container } = render(<Table withEditRow={false} />);
    const cells = container.querySelectorAll("tbody tr:first-child td");
    expect((cells[0] as HTMLElement).dataset.label).toBe("User");
    expect((cells[1] as HTMLElement).dataset.label).toBe("Last login");
    // an empty header gives no label (the actions column)
    expect((cells[2] as HTMLElement).dataset.label).toBeUndefined();
  });

  it("leaves full-width rows alone", () => {
    const { container } = render(<Table withEditRow />);
    const editCell = container.querySelector("tbody tr:nth-child(2) td") as HTMLElement;
    expect(editCell.dataset.label).toBeUndefined();
  });
});
