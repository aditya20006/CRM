"use client";

import clsx from "clsx";
import { useEffect, useState } from "react";
import { Avatar, Button, fieldClass } from "@/components/ui";

interface User {
  id: string;
  name: string;
  role: string;
}

export default function LoginPage() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d.me) return window.location.replace(nextPath());
        setUsers(d.users ?? []);
        setNeedsPassword(Boolean(d.passwordRequired));
      })
      .catch(() => setError("Couldn't reach the server. Try again."));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) return setError("Choose who you are.");
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBusy(false);
      return setError(data.error || "Sign-in failed.");
    }
    window.location.replace(nextPath());
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-5 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-[15px] font-bold text-primary-fg">V</span>
          <span className="text-[17px] font-semibold text-text">Veloce</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-text">Sign in</h1>
        <p className="mt-1.5 text-[14px] text-muted">Each teammate sees only the emails, meetings and notes they were part of.</p>

        <form onSubmit={submit} className="mt-7 space-y-5">
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-text">Account</legend>
            {!users ? (
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-[58px] animate-pulse rounded-xl bg-surface-2" />
                ))}
              </div>
            ) : (
              <div className="space-y-2" role="radiogroup">
                {users.map((u) => (
                  <label
                    key={u.id}
                    className={clsx(
                      "flex cursor-pointer items-center gap-3 rounded-xl border bg-surface px-3.5 py-2.5 transition-colors",
                      userId === u.id ? "border-accent ring-2 ring-accent/20" : "border-border hover:border-border-strong",
                    )}
                  >
                    <input
                      type="radio"
                      name="user"
                      value={u.id}
                      checked={userId === u.id}
                      onChange={() => setUserId(u.id)}
                      className="sr-only"
                    />
                    <Avatar name={u.name} />
                    <span className="min-w-0">
                      <span className="block text-[14px] font-medium text-text">{u.name}</span>
                      <span className="block text-[13px] text-subtle">{u.role}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          {needsPassword && (
            <div>
              <label htmlFor="password" className="mb-1.5 block text-[13px] font-medium text-text">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={fieldClass}
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}

          <Button type="submit" variant="primary" loading={busy} className="h-10 w-full justify-center">
            Sign in
          </Button>
        </form>
      </div>
    </main>
  );
}

function nextPath() {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}
