"use client";

import { useState, type FormEvent } from "react";
import { useAuthUser } from "@/components/auth/auth-user-provider";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { UserAvatar } from "@/components/ui/user-avatar";
import { ApiClientError, apiRequest } from "@/lib/api-client";
import { authUserDisplayName, type AuthUserProfile } from "@/lib/auth-user";

export function ProfileForm() {
  const { user, loading, error: loadError, refresh, updateProfile } = useAuthUser();
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const inputName = name ?? user?.profile?.displayName ?? "";
  const displayName = inputName.trim() || (user ? authUserDisplayName(user) : "");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    const trimmed = inputName.trim();
    if (!trimmed) {
      setError("Enter your full name.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const updated = await apiRequest<{ profile?: AuthUserProfile | null }>("users/me", {
        method: "PATCH",
        body: { displayName: trimmed },
      });
      const nextProfile: AuthUserProfile = {
        displayName: updated.profile?.displayName ?? trimmed,
        avatarUrl: updated.profile?.avatarUrl ?? user.profile?.avatarUrl ?? null,
        timezone: updated.profile?.timezone ?? user.profile?.timezone ?? null,
        locale: updated.profile?.locale ?? user.profile?.locale ?? null,
      };
      updateProfile(nextProfile);
      setName(nextProfile.displayName ?? trimmed);
      setMessage("Profile saved.");
    } catch (reason) {
      setError(reason instanceof ApiClientError ? reason.message : "Could not save your profile.");
    } finally {
      setSaving(false);
    }
  }

  if (loading && !user) {
    return (
      <LoadingBlock
        label="Loading your profile"
        className="max-w-2xl rounded-lg border border-line bg-surface py-12"
      />
    );
  }

  if (!user) {
    return (
      <div
        role="alert"
        className="flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700"
      >
        <span>{loadError || "Sign in to load your profile."}</span>
        <button
          type="button"
          onClick={refresh}
          className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium hover:bg-red-100"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={save} className="max-w-2xl space-y-6">
      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={refresh}
            className="rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-medium hover:bg-amber-100"
          >
            Retry
          </button>
        </div>
      )}
      <div className="flex items-center gap-4">
        <UserAvatar
          name={displayName}
          email={user.email}
          src={user.profile?.avatarUrl}
          size="xl"
        />
        <div>
          <p className="font-medium text-ink">Profile photo</p>
          <p className="text-sm text-faint">
            {user.profile?.avatarUrl
              ? "Shown across Metrispot wherever your account appears."
              : "No profile photo is set, so your initials are shown instead."}
          </p>
        </div>
      </div>
      <label className="block text-sm font-medium text-muted">
        Full name
        <input
          required
          maxLength={160}
          value={inputName}
          onChange={(event) => setName(event.target.value)}
          className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 text-ink"
        />
      </label>
      <label className="block text-sm font-medium text-muted">
        Email address
        <input
          readOnly
          value={user.email}
          className="mt-1.5 h-10 w-full rounded-lg border border-line bg-sunken px-3 text-ink"
        />
        <span className="mt-1 block text-xs text-faint">Email changes require verification.</span>
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {message && <p role="status" className="text-sm text-green-700">{message}</p>}
      <button
        disabled={saving}
        aria-busy={saving}
        className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
      >
        {saving ? <LoadingLabel>Saving profile</LoadingLabel> : "Save changes"}
      </button>
    </form>
  );
}
