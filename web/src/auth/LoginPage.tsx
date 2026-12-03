import { useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, ShieldCheck, Stethoscope } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, json } from "../api/client";
import type { Me } from "../api/types";
import { Notice } from "../ui/Notice";
import { inputClass, primaryButton } from "../ui/styles";

export default function LoginPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = await api<Me>("/auth/login", { method: "POST", body: json({ username, password }) });
      queryClient.clear(); // a new user must never see the previous user's cached records
      queryClient.setQueryData(["me"], me);
      navigate("/", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh bg-paper lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      {/* Identity panel */}
      <section className="relative hidden overflow-hidden bg-navy-900 text-white lg:block">
        <img src="/login-hospital-bg.jpg" alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 size-full object-cover object-center opacity-25 mix-blend-luminosity" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-br from-navy-950/90 via-navy-900/85 to-brand-800/70" />
        <div className="relative flex h-full flex-col justify-between p-12">
          <div className="flex w-fit items-center gap-4 rounded bg-white px-4 py-3">
            <img src="/logo-amcgh.png" alt="Ahsania Mission Cancer & General Hospital" className="h-12 w-auto" />
            <span aria-hidden="true" className="h-10 w-px bg-ink-200" />
            <img src="/logo-bigmatrix.png" alt="Big-Matrix Lab, Research & Development" className="h-9 w-auto" />
            <img src="/logo-nsu.png" alt="North South University" className="h-12 w-auto" />
          </div>
          <div className="max-w-lg">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-200">Clinical Data Platform</p>
            <h1 className="mt-3 text-4xl font-semibold leading-tight tracking-tight">AMCGH Data Capture</h1>
            <p className="mt-4 text-base leading-relaxed text-white/75">Structured patient records for the lung cancer imaging study: capture reports and films, review the values, and approve them for the research dataset.</p>
            <ul className="mt-8 space-y-3 text-sm text-white/85">
              <li className="flex items-center gap-3">
                <Stethoscope aria-hidden="true" className="size-5 text-brand-300" />
                Patient chart with the study's clinical variables
              </li>
              <li className="flex items-center gap-3">
                <ClipboardCheck aria-hidden="true" className="size-5 text-brand-300" />
                Doctor entry, admin review and approval
              </li>
              <li className="flex items-center gap-3">
                <ShieldCheck aria-hidden="true" className="size-5 text-brand-300" />
                No names, addresses, phone numbers or national IDs are stored
              </li>
            </ul>
          </div>
          <p className="text-xs text-white/50">Ahsania Mission Cancer &amp; General Hospital · Big-Matrix Lab · North South University</p>
        </div>
      </section>

      {/* Sign-in */}
      <section className="flex flex-col items-center justify-center px-4 py-10">
        <div className="mb-6 flex items-center gap-3 lg:hidden">
          <img src="/logo-amcgh.png" alt="Ahsania Mission Cancer & General Hospital" className="h-10 w-auto" />
          <span className="text-lg font-semibold text-ink-900">AMCGH Data Capture</span>
        </div>
        <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-md border border-ink-200 bg-white p-6 shadow-float">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-ink-900">Sign in</h2>
            <p className="mt-0.5 text-sm text-ink-600">Use the ID and password issued by your administrator.</p>
          </div>
          <label className="block">
            <span className="text-[0.8125rem] font-medium text-ink-800">ID</span>
            <input type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} />
          </label>
          <label className="block">
            <span className="text-[0.8125rem] font-medium text-ink-800">Password</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
          </label>
          {error && <Notice tone="error">{error}</Notice>}
          <button type="submit" disabled={busy} className={`${primaryButton} w-full`}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="mt-5 max-w-sm text-center text-xs text-ink-500">Authorised clinical staff only. Activity on this system is recorded.</p>
      </section>
    </main>
  );
}
