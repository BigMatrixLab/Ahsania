import { describe, expect, it } from "vitest";
import { availableActions, canDelete, canEdit, canReadAgain } from "./permissions";

describe("canEdit", () => {
  it.each([
    ["doctor", "draft", true],
    ["doctor", "processing", false],
    ["doctor", "pending_admin", false],
    ["doctor", "approved", false],
    ["admin", "draft", false],
    ["admin", "pending_admin", false],
    ["admin", "approved", false],
  ] as const)("%s on %s -> %s", (role, status, expected) => {
    expect(canEdit(role, status)).toBe(expected);
  });
});

describe("availableActions", () => {
  it("lets a doctor send a draft to the admin", () => {
    expect(availableActions("doctor", "draft")).toEqual(["submit"]);
  });
  it("lets a doctor stop the AI and fill the form in by hand", () => {
    expect(availableActions("doctor", "processing")).toEqual(["fill_by_hand"]);
  });
  it("lets the admin approve or send back", () => {
    expect(availableActions("admin", "pending_admin")).toEqual(["approve", "return"]);
  });
  it("lets the admin reopen an approved record", () => {
    expect(availableActions("admin", "approved")).toEqual(["reopen"]);
  });
  it("gives a doctor nothing to do while the admin decides", () => {
    expect(availableActions("doctor", "pending_admin")).toEqual([]);
  });
  it("gives the admin nothing to do on a draft", () => {
    expect(availableActions("admin", "draft")).toEqual([]);
  });
});

describe("canReadAgain", () => {
  const failed = { status: "draft", extraction_status: "failed" } as const;
  it("is for a doctor whose photo could not be read and who has typed nothing", () => {
    expect(canReadAgain("doctor", failed, {})).toBe(true);
    expect(canReadAgain("doctor", failed, { a: null, b: " ", c: [{ d: null }] })).toBe(true);
  });
  it("is refused once anything is typed: false and 0 are answers", () => {
    expect(canReadAgain("doctor", failed, { a: false })).toBe(false);
    expect(canReadAgain("doctor", failed, { c: [{ d: 0 }] })).toBe(false);
  });
  it("is refused to the admin and for any other state", () => {
    expect(canReadAgain("admin", failed, {})).toBe(false);
    expect(canReadAgain("doctor", { status: "draft", extraction_status: "done" }, {})).toBe(false);
    expect(canReadAgain("doctor", { status: "processing", extraction_status: "pending" }, {})).toBe(false);
  });
  it("is also for a photo that was saved to fill by hand, while the form is still empty", () => {
    const skipped = { status: "draft", extraction_status: "skipped" } as const;
    expect(canReadAgain("doctor", skipped, {})).toBe(true);
    expect(canReadAgain("doctor", skipped, { age_years: 65 })).toBe(false);
  });
});

describe("canDelete", () => {
  const mine = { created_by_id: 1, sent_to_admin: false };
  it.each([
    ["processing", true],
    ["draft", true],
    ["pending_admin", false],
    ["approved", false],
  ] as const)("my unsent %s -> %s", (status, expected) => {
    expect(canDelete({ id: 1, role: "doctor" }, { ...mine, status })).toBe(expected);
  });
  it("refuses a draft the admin sent back", () => {
    expect(canDelete({ id: 1, role: "doctor" }, { ...mine, status: "draft", sent_to_admin: true })).toBe(false);
  });
  it("refuses another doctor's draft and the admin", () => {
    expect(canDelete({ id: 2, role: "doctor" }, { ...mine, status: "draft" })).toBe(false);
    expect(canDelete({ id: 1, role: "admin" }, { ...mine, status: "draft" })).toBe(false);
  });
});
