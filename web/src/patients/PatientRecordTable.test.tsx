// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { usePatient } from "../api/hooks";
import { PatientRecordTable } from "./PatientRecordTable";

vi.mock("../auth/RequireAuth", () => ({ useCurrentUser: () => ({ id: 1, name: "D", username: "d", role: "doctor" }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const fields = [
  { key: "visit_date", label: "Visit date", type: "date", required: true, section: "Visit" },
  { key: "notes", label: "Notes", type: "text", required: false, section: "Other" },
];
const template = { key: "import_patient", title: "Import", version: 1, phase: 1, kind: "form", locked: false, definition: { key: "import_patient", fields } };
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function Desk({ onShow }: { onShow?: (id: string) => void }) {
  const patient = usePatient("RC1");
  return patient.data ? <PatientRecordTable patient={patient.data} markAi onShowDocument={onShow} /> : null;
}

it.each([
  ["Use new", "new", "later"],
  ["Keep current", "current", "first"],
])("settles a conflict with %s", async (button, keep, expected) => {
  const onShow = vi.fn();
  const sent: unknown[] = [];
  let saved: Record<string, unknown> = {
    id: "r1", reg_no: "RC1", template_key: "import_patient", status: "draft", created_at: "2026-12-01", document_date: null, row_version: 3,
    values: { notes: "first" }, events: [], errors: [], conflict_count: 1, hospital_snapshot: null, template,
    extraction: { model: "m", fields: {}, conflicts: [{ field: "notes", value: "later", record_id: "d2" }] },
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/templates") return reply([template]);
    if (url === "/api/patients/RC1") return reply({ reg_no: "RC1", records: [saved, { id: "d2", template_key: "patient_documents" }] });
    if (url === "/api/records/r1/chart-conflict") {
      sent.push(JSON.parse(String(init.body)));
      saved = { ...saved, row_version: 4, conflict_count: 0, values: { notes: expected }, extraction: { model: "m", fields: {}, conflicts: [] } };
    }
    return reply(saved);
  }));
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <Desk onShow={onShow} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByRole("tab", { name: /Baseline.*1 conflict/ })).toBeTruthy();
  await userEvent.click(await screen.findByRole("tab", { name: /Other.*1 conflict/ }));
  expect(screen.getByRole("group", { name: "Conflict on Notes" }).textContent).toContain("New document says later");
  await userEvent.click(screen.getByRole("button", { name: "Show document" }));
  expect(onShow).toHaveBeenCalledWith("d2");
  await userEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Conflict on Notes" })).toBeNull());
  expect(sent).toEqual([{ row_version: 3, field: "notes", keep }]);
  expect((screen.getByLabelText("Notes") as HTMLInputElement).value).toBe(expected);
});

it("starts an empty form from the first typed answer and keeps the same input", async () => {
  let saved: Record<string, unknown> | null = null;
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/templates") return reply([template]);
    if (url === "/api/patients/RC1") return reply({ reg_no: "RC1", records: saved ? [saved] : [] });
    if (url === "/api/records" && init.method === "POST") {
      posts.push(url);
      saved = { id: "r1", reg_no: "RC1", template_key: "import_patient", status: "draft", created_at: "2026-12-01", document_date: null, row_version: 1, values: { visit_date: "2026-12-01" }, events: [], errors: [], extraction: null, hospital_snapshot: null, template };
      return reply(saved);
    }
    if (init.method === "PATCH") {
      saved = { ...saved, values: JSON.parse(String(init.body)).values, row_version: 2 };
      return reply(saved);
    }
    return reply(saved);
  }));
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <Desk />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole("tab", { name: /Other/ }));
  expect(posts).toHaveLength(0);
  const input = screen.getByLabelText("Notes");
  await userEvent.type(input, "seen");
  await screen.findByText("Draft", {}, { timeout: 4000 });
  expect(screen.queryByRole("link", { name: /Open record/ })).toBeNull();
  await waitFor(() => expect(saved?.values).toEqual({ visit_date: "2026-12-01", notes: "seen" }));
  expect(posts).toHaveLength(1);
  expect(screen.getByLabelText("Notes")).toBe(input);
  expect(document.activeElement).toBe(input);
});
