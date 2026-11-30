"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getSupabaseBrowser } from "@/lib/rack/supabase/browser";
import { errorMessage } from "@/lib/rack/table";
import { AuthPanel } from "./AuthPanel";
import { useSession } from "./RackShell";
import { Button, Card, EmptyState, ErrorNote, PoolBallLoader } from "./ui";

type Preview = { guest_name: string; invited_by: string | null; matches_played: number; status: "open" | "claimed" | "expired" };

/**
 * Where a guest lands from an invite link: see whose record it is, sign up
 * (or in), and take it. Every match, stat and head-to-head moves across in
 * one database call (rack_claim_guest).
 */
export function ClaimView({ code }: { code: string }) {
  const supabase = getSupabaseBrowser();
  const { user, profile, loading } = useSession();
  const [preview, setPreview] = useState<Preview | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!supabase) return;
    void supabase
      .rpc("rack_preview_guest_invite", { p_code: code })
      .then(({ data }: { data: Preview[] | Preview | null }) => {
        const row = Array.isArray(data) ? data[0] : data;
        setPreview(row ?? null);
      });
  }, [supabase, code]);

  async function claim() {
    if (!supabase) return;
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc("rack_claim_guest", { p_code: code });
    setBusy(false);
    if (err) return setError(errorMessage(err, "Couldn't claim that record."));
    setDone(true);
  }

  if (preview === undefined || loading) return <PoolBallLoader label="Checking the invite" />;

  if (!preview || preview.status !== "open") {
    return (
      <EmptyState title={preview?.status === "claimed" ? "Already claimed" : "This invite doesn't work"}>
        <p>
          {preview?.status === "claimed"
            ? "This record has already been moved to an account."
            : "The link may have expired. Ask whoever added you to send a fresh one."}
        </p>
      </EmptyState>
    );
  }

  if (done) {
    return (
      <Card className="rack-pop space-y-3 text-center">
        <p className="font-[family-name:var(--rack-font-display)] text-3xl tracking-wide">It&apos;s yours</p>
        <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
          {preview.guest_name}&apos;s matches, stats and head-to-heads are now on your account.
        </p>
        <Link href="/rack/profile">
          <Button variant="primary" className="w-full">See your profile</Button>
        </Link>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-2 text-center">
        <p className="text-[11px] font-semibold uppercase tracking-[0.32em] text-[hsl(var(--rack-accent))]">
          Guest record
        </p>
        <p className="font-[family-name:var(--rack-font-display)] text-3xl tracking-wide">{preview.guest_name}</p>
        <p className="text-sm text-[hsl(var(--rack-fg-muted))]">
          {preview.matches_played} {preview.matches_played === 1 ? "match" : "matches"} played
          {preview.invited_by ? ` · added by ${preview.invited_by}` : ""}
        </p>
      </Card>

      {!user ? (
        <>
          <p className="text-center text-sm text-[hsl(var(--rack-fg-muted))]">
            Create an account (or sign in), then claim it.
          </p>
          <AuthPanel />
        </>
      ) : (
        <Card className="space-y-3">
          <p className="text-sm">
            Move <strong>{preview.guest_name}</strong>&apos;s record onto{" "}
            <strong>{profile?.name ?? "your account"}</strong>? The guest is removed afterwards — this
            can&apos;t be undone.
          </p>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void claim()}>
            {busy ? "Moving it over…" : `Claim ${preview.guest_name}'s record`}
          </Button>
        </Card>
      )}
    </div>
  );
}
