import { describe, expect, it } from "vitest";
import type { EventOut } from "../api/types";
import { aiChartFields, rebase } from "./aiFields";

const event = (id: number, extra: Partial<EventOut>): EventOut => ({ id, action: "edit", comment: null, actor_name: "D", created_at: "", field_changes: null, field_flags: null, ...extra });

describe("aiChartFields", () => {
  const record = {
    extraction: { model: "m", fields: {}, from_documents: [{ record_id: "d", template: "t", fields: ["age", "sex"] }] },
    events: [
      event(1, { field_changes: [{ path: "sex", old: "female", new: null }] }),
      event(2, { comment: "filled from an uploaded document" }),
      event(3, { field_changes: [{ path: "age", old: 60, new: 61 }] }),
    ],
    values: { age: 61, sex: "male" },
  };

  it("separates answers changed after the AI filled them", () => {
    const { filled, edited } = aiChartFields(record, record.values);
    expect([...filled]).toEqual(["sex"]);
    expect([...edited]).toEqual(["age"]);
  });

  it("counts an unsaved change, and restores the mark when the value is put back", () => {
    const { filled, edited } = aiChartFields(record, { age: 60, sex: "female" });
    expect([...filled]).toEqual(["age"]);
    expect([...edited]).toEqual(["sex"]);
  });

  it("marks an accepted conflicting value as filled by the AI", () => {
    const accepted = {
      extraction: { ...record.extraction, from_documents: [...record.extraction.from_documents, { record_id: "e", template: "t", fields: ["age"] }] },
      events: [...record.events, event(4, { comment: "filled from an uploaded document", field_changes: [{ path: "age", old: 61, new: 62 }] })],
      values: { age: 62, sex: "male" },
    };
    expect(aiChartFields(accepted, accepted.values).filled.has("age")).toBe(true);
    expect(aiChartFields(accepted, { age: 63, sex: "male" }).edited.has("age")).toBe(true);
  });
});

it("keeps unsaved answers when newer values arrive", () => {
  expect(rebase({ a: 1 }, { a: 1, b: 2 }, { a: 1, c: 3 })).toEqual({ a: 1, b: 2, c: 3 });
});
