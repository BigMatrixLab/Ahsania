import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api/client";
import { dangerButton, quietButton } from "../ui/styles";

/** Delete a capture after an on-screen "are you sure" (no browser dialog: the Android app may not show one). */
export function DeleteButton({ recordId, onDeleted, what = "capture" }: { recordId: string; onDeleted?: () => void; what?: string }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api<void>(`/records/${recordId}`, { method: "DELETE" });
      onDeleted?.();
      queryClient.removeQueries({ queryKey: ["record", recordId] });
      void queryClient.invalidateQueries({ queryKey: ["records"] });
      void queryClient.invalidateQueries({ queryKey: ["patients"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
      setBusy(false);
    }
  }

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className={`inline-flex items-center gap-1.5 font-semibold text-red-700 transition-colors hover:bg-red-50 active:bg-red-100 ${what === "capture" ? "min-h-11 rounded-lg px-3 py-1.5 text-sm" : "min-h-8 rounded bg-white px-2.5 text-xs"}`}>
        Delete
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-1.5 text-sm">
      <span className="font-medium text-red-800">Delete this {what}?</span>
      <button type="button" disabled={busy} onClick={() => void remove()} className={dangerButton}>
        Yes, delete
      </button>
      <button type="button" disabled={busy} onClick={() => setAsking(false)} className={quietButton}>
        Cancel
      </button>
      {error && (
        <span role="alert" className="w-full text-red-700">
          {error}
        </span>
      )}
    </span>
  );
}
