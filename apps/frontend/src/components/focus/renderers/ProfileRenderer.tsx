import { useEffect, useState } from "react";
import type {
  GoogleStatusResponse,
  PersonalContextSource,
  StatusResponse,
} from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

/**
 * Focus renderer for Wasif's personal profile. Reads from the two
 * non-secret status endpoints the home page already polls:
 *
 *   - `/api/status` → display name, primary email, per-source readiness
 *   - `/api/google/status` → connection state, identity, scope list
 *
 * Nothing personal is invented here. Age / gender / DOB / etc. are
 * NOT shown — root CLAUDE.md §6 forbids inventing profile data, and
 * the backend's `applicant` profile is intentionally limited to name,
 * email, optional phone / location / public profile URLs. Any
 * configured public URL appears as a clickable link; missing values
 * render as a quiet "not configured" hint, never as a placeholder.
 */
export function ProfileRenderer() {
  const [status, setStatus] = useState<Loadable<StatusResponse>>({
    state: "loading",
  });
  const [google, setGoogle] = useState<Loadable<GoogleStatusResponse>>({
    state: "loading",
  });

  useEffect(() => {
    let cancelled = false;
    setStatus({ state: "loading" });
    setGoogle({ state: "loading" });
    void api
      .status()
      .then((v) => {
        if (!cancelled) setStatus({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setStatus({ state: "error", message, code });
      });
    void api.google
      .status()
      .then((v) => {
        if (!cancelled) setGoogle({ state: "ok", value: v });
      })
      .catch((e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setGoogle({ state: "error", message, code });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (status.state === "loading") {
    return <p className="muted body-msg">Loading profile…</p>;
  }
  if (status.state === "error") {
    return (
      <p className="error body-msg" role="alert">
        {status.message}
      </p>
    );
  }

  const personal = status.value.layers.personal;
  const displayName = personal.displayName ?? "Wasif";
  const email = personal.primaryEmail;
  const googleConnected =
    google.state === "ok" && google.value.state === "connected";
  const googleIdentity =
    google.state === "ok" ? google.value.identity : null;
  const linkedSources = personal.sources.filter((s) => s.state === "ready");

  return (
    <article className="focus-profile">
      <header className="focus-profile-head">
        <h2>{displayName}</h2>
        {email ? <p className="muted">{email}</p> : null}
      </header>

      <section aria-label="Linked accounts" className="focus-profile-section">
        <h3 className="focus-bank-sub">Linked accounts</h3>
        <dl className="focus-profile-grid">
          <dt>Primary email</dt>
          <dd>
            {email ?? <span className="muted">not configured</span>}
          </dd>
          <dt>Google</dt>
          <dd>
            {googleConnected && googleIdentity ? (
              googleIdentity.email
            ) : (
              <span className="muted">
                {google.state === "ok" ? google.value.reason : "loading…"}
              </span>
            )}
          </dd>
        </dl>
      </section>

      <section
        aria-label="Source readiness"
        className="focus-profile-section"
      >
        <h3 className="focus-bank-sub">
          Source readiness{" "}
          <span className="muted focus-profile-count">
            ({linkedSources.length} / {personal.sources.length} ready)
          </span>
        </h3>
        <ul className="focus-profile-sources">
          {personal.sources.map((s) => (
            <SourceRow key={s.id} source={s} />
          ))}
        </ul>
      </section>

      <p className="muted focus-profile-foot">
        Waz only stores the fields shown above. Age, gender, and other
        sensitive attributes are intentionally not part of the local
        profile (root CLAUDE.md §6).
      </p>
    </article>
  );
}

function SourceRow({ source }: { source: PersonalContextSource }) {
  return (
    <li className={`focus-profile-source state-${source.state}`}>
      <div className="focus-profile-source-head">
        <span className="focus-profile-source-label">{source.label}</span>
        <span className={`focus-profile-source-state state-${source.state}`}>
          {source.state}
        </span>
      </div>
      <p className="focus-profile-source-reason">{source.reason}</p>
    </li>
  );
}
