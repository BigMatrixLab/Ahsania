// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FieldDef } from "../api/types";
import { pageList, ReadingWarnings } from "./ReadingWarnings";

const FIELDS: FieldDef[] = [{ key: "age_years", label: "Age", type: "number", required: false }];

afterEach(cleanup);

describe("ReadingWarnings", () => {
  it("shows nothing when there is nothing to check", () => {
    const { container } = render(<ReadingWarnings warnings={[]} fields={FIELDS} onGoTo={() => {}} />);
    expect(container.innerHTML).toBe("");
  });

  it("names the pages that were not read", () => {
    render(
      <ReadingWarnings
        warnings={[
          { type: "page_not_read", pages: [2], field: null },
          { type: "page_cut_off", pages: [3], field: null },
        ]}
        fields={FIELDS}
        onGoTo={() => {}}
      />,
    );
    expect(screen.getByText(/Page 2 could not be read/)).toBeTruthy();
    expect(screen.getByText(/Page 3 was not fully read/)).toBeTruthy();
  });

  it("takes the reader to a field the pages disagree on", async () => {
    const onGoTo = vi.fn();
    render(<ReadingWarnings warnings={[{ type: "pages_differ", pages: [1, 3], field: "age_years" }]} fields={FIELDS} onGoTo={onGoTo} />);
    expect(screen.getByText(/pages 1 and 3 do not say the same/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Age" }));
    expect(onGoTo).toHaveBeenCalledWith("age_years");
  });
});

it("lists pages in words", () => {
  expect([pageList([2]), pageList([1, 3]), pageList([1, 2, 4])]).toEqual(["page 2", "pages 1 and 3", "pages 1, 2 and 4"]);
});
