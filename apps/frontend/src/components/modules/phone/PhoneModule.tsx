import { useEffect, useState } from "react";
import type { PhoneSummaryResponse } from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";
import { isFocused, useFocus } from "../../focus/context";

const REFRESH_MS = 60_000;

/**
 * Phone rail module — compact summary of unread SMS, device status,
 * and coarse location. Click the panel to open the detailed
 * phone view (full message list, device status, app context,
 * compose) in the Focus Panel.
 *
 * The summary is intentionally minimal: it never echoes a message
 * body that could be a verification code or other sensitive snippet.
 * The detail panel renders body previews only after the user clicks
 * in.
 */
export function PhoneModule() {
  const [state, setState] = useState<Loadable<PhoneSummaryResponse>>({
    state: "loading",
  });
  const { focus, toggleFocus } = useFocus();
  const selection = { kind: "phone" as const, id: "labeeb" };
  const active = isFocused(focus, selection);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void api.phone
        .summary()
        .then(
          (v) => {
            if (!cancelled) setState({ state: "ok", value: v });
          },
          (e) => {
            if (cancelled) return;
            const { message, code } = errorMessage(e);
            setState({ state: "error", message, code });
          },
        );
    };
    load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  return (
    <section
      className={`rail-module rail-module-phone${active ? " active" : ""}`}
      aria-label="Phone"
    >
      <button
        type="button"
        className="rail-module-head-button"
        onClick={() => toggleFocus(selection)}
        aria-expanded={active}
      >
        <header className="rail-module-head">
          <h3>Phone</h3>
          <ProviderPill state={state} />
        </header>
      </button>
      <div className="rail-module-body">
        <Summary state={state} />
      </div>
    </section>
  );
}

function ProviderPill({ state }: { state: Loadable<PhoneSummaryResponse> }) {
  if (state.state !== "ok") return null;
  const s = state.value.status;
  const provider = s.provider;
  if (provider === "none") {
    return <span className="rail-module-badge state-not-configured">not set up</span>;
  }
  if (provider === "mock") {
    return <span className="rail-module-badge state-mock">mock</span>;
  }
  return s.connected ? (
    <span className="rail-module-badge state-ready">live</span>
  ) : (
    <span className="rail-module-badge state-not-connected">offline</span>
  );
}

function Summary({ state }: { state: Loadable<PhoneSummaryResponse> }) {
  if (state.state === "loading") return <p className="muted">Loading…</p>;
  if (state.state === "error")
    return (
      <p className="error" role="alert">
        {state.message}
      </p>
    );
  const status = state.value.status;
  const summary = state.value.summary;
  if (status.provider === "none") {
    return (
      <p className="muted">
        No phone provider configured. Set <code>LABZ_SMS_PROVIDER</code> in{" "}
        <code>.env</code> to enable.
      </p>
    );
  }
  if (!summary) {
    return <p className="muted">{status.note}</p>;
  }
  return (
    <dl className="rail-module-summary">
      <dt>Unread</dt>
      <dd>{summary.unreadCount}</dd>
      {summary.device ? (
        <>
          <dt>Battery</dt>
          <dd>
            {summary.device.batteryPercent ?? "—"}%{" "}
            {summary.device.doNotDisturb ? "· DND on" : ""}
          </dd>
        </>
      ) : null}
      {summary.location ? (
        <>
          <dt>Place</dt>
          <dd>{summary.location.coarseLabel}</dd>
        </>
      ) : null}
      {summary.lastMessage ? (
        <>
          <dt>Latest</dt>
          <dd className="phone-last-from">
            {summary.lastMessage.contact.displayName ??
              summary.lastMessage.contact.phoneNumberMasked}
          </dd>
        </>
      ) : null}
    </dl>
  );
}
