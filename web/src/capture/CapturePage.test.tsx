// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PreparedPage } from "../imaging/render";
import { MAX_PAGES } from "./bulk";
import CapturePage from "./CapturePage";

const pdfToPages = vi.fn();
const enqueue = vi.fn();
const flushOutbox = vi.fn();
vi.mock("../imaging/pdf", async (original) => ({ ...(await original<typeof import("../imaging/pdf")>()), pdfToPages: (...args: unknown[]) => pdfToPages(...args) }));
vi.mock("../auth/RequireAuth", () => ({ useCurrentUser: () => ({ id: 1, name: "D", username: "d", role: "doctor" }) }));
vi.mock("../outbox/OutboxContext", () => ({ useOutbox: () => ({ refresh: async () => {} }) }));
vi.mock("../outbox/outbox", () => ({ enqueue: (...a: unknown[]) => enqueue(...a), flushOutbox: (...a: unknown[]) => flushOutbox(...a) }));
vi.mock("./CropEditor", () => ({
  CropEditor: ({ onDone }: { onDone: (page: PreparedPage) => void }) => <button onClick={() => onDone({ blob: new Blob(["x"]), width: 1, height: 1, blur: 500 })}>Use photo</button>,
}));

const page = (): PreparedPage => ({ blob: new Blob(["x"], { type: "image/jpeg" }), width: 100, height: 140, blur: 500 });
const pdf = (name: string) => new File(["%PDF-1.4"], name, { type: "application/pdf" });
const photo = new File(["x"], "photo.jpg", { type: "image/jpeg" });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  let n = 0;
  pdfToPages.mockReset().mockResolvedValue({ pages: [page(), page()], total: 2 });
  enqueue.mockReset().mockImplementation(async () => ({ id: `q${++n}` }));
  flushOutbox.mockReset().mockImplementation(async () => new Map(Array.from({ length: n }, (_, i) => [`q${i + 1}`, { outcome: "done", recordId: `r${i + 1}` }])));
  URL.createObjectURL = vi.fn(() => "blob:new");
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ close() {} })));
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/patients/RC7" ? reply({ reg_no: "RC7", record_count: 3, profile: { age_years: 58, sex: "male" }, records: [{ template_key: "patient_documents" }, { template_key: "patient_documents" }, { template_key: "import_patient" }] }) : reply({ detail: "Patient not found" }, 404),
  ));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  const { pathname, search } = useLocation();
  return <p>at {pathname + search}</p>;
}

function open(path = "/capture") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={new QueryClient()}>
        <Routes>
          <Route path="/capture" element={<CapturePage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

it("asks for the patient ID before any documents", async () => {
  open();
  expect(screen.queryByTestId("files-input")).toBeNull();
  await userEvent.type(screen.getByLabelText(/Patient ID/), "rc 12");
  expect(await screen.findByText("New patient")).toBeTruthy();
  expect(screen.getByTestId("files-input")).toBeTruthy();
});

it("shows who an existing patient is", async () => {
  open("/capture?patient=RC7");
  expect(await screen.findByText("Existing patient")).toBeTruthy();
  expect(screen.getByText("58 years · male · 2 documents")).toBeTruthy();
  expect(screen.getByText(/added to RC7's chart/)).toBeTruthy();
});

it("refuses a malformed ID", async () => {
  open();
  await userEvent.type(screen.getByLabelText(/Patient ID/), "123");
  expect(screen.getByText("Patient ID must be RC followed by numbers")).toBeTruthy();
});

it("uploads each file as its own document for the one patient", async () => {
  open("/capture?patient=RC7");
  await userEvent.upload(screen.getByTestId("files-input"), [pdf("rx.pdf"), pdf("ct.pdf")]);
  fireEvent.drop(screen.getByTestId("drop-zone"), { dataTransfer: { files: [pdf("extra.pdf")] } });
  await userEvent.click(await screen.findByRole("button", { name: "Remove extra.pdf" }));
  await userEvent.click(screen.getByRole("button", { name: "Upload 2 documents for RC7" }));
  expect(await screen.findByText("at /review?focus=r1")).toBeTruthy();
  expect(enqueue).toHaveBeenCalledTimes(2);
  for (const [meta, pages, user] of enqueue.mock.calls) {
    expect(meta).toEqual({ reg_no: "RC7", template_key: "patient_documents", fill_by_hand: false });
    expect(pages).toHaveLength(2);
    expect(user).toBe(1);
  }
});

it("keeps photos taken in a row together", async () => {
  open("/capture?patient=RC7");
  for (let i = 0; i < 2; i++) {
    await userEvent.upload(screen.getByTestId("camera-input"), photo);
    await userEvent.click(await screen.findByRole("button", { name: "Use photo" }));
  }
  expect(screen.getByText(/2 pages/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Done with this document" }));
  await userEvent.upload(screen.getByTestId("camera-input"), photo);
  await userEvent.click(await screen.findByRole("button", { name: "Use photo" }));
  expect(screen.getByRole("button", { name: "Upload 2 documents for RC7" })).toBeTruthy();
});

it("names files that cannot be used and keeps the others", async () => {
  pdfToPages
    .mockRejectedValueOnce(new Error("PasswordException"))
    .mockResolvedValueOnce({ pages: Array.from({ length: MAX_PAGES }, page), total: MAX_PAGES + 5 });
  open("/capture?patient=RC7");
  await userEvent.upload(screen.getByTestId("files-input"), [pdf("bad.pdf"), pdf("long.pdf"), pdf("ok.pdf")]);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(/bad\.pdf: This PDF could not be opened/);
  expect(alert.textContent).toMatch(/long\.pdf: This PDF has 25 pages/);
  expect(screen.getByRole("button", { name: "Upload 1 document for RC7" })).toBeTruthy();
});

it("keeps documents on the device when offline", async () => {
  flushOutbox.mockResolvedValue(new Map([["q1", { outcome: "retry" }]]));
  open("/capture?patient=RC7");
  await userEvent.upload(screen.getByTestId("files-input"), pdf("rx.pdf"));
  await userEvent.click(await screen.findByRole("button", { name: /Upload 1 document/ }));
  await waitFor(() => expect(screen.getByText("at /")).toBeTruthy());
});
