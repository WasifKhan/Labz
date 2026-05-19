import { useCallback, useEffect, useState } from "react";
import type {
  DeviceStatus,
  InstalledApp,
  PhoneAppsResponse,
  PhoneDeviceStatusResponse,
  PhoneLocationResponse,
  PhoneMessagesResponse,
  PhonePermissionState,
  SendMessageResult,
  TextMessage,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

type Tab = "messages" | "device" | "compose";

/**
 * Phone detail panel — lives in the Focus Panel when the operator
 * clicks the Phone rail card. Tabs:
 *
 *   - Messages: recent SMS/MMS rows + last-message context.
 *   - Device:   battery, OS, location, installed-app metadata.
 *   - Compose:  send a new SMS via the configured provider.
 *
 * Sensitive snippets (verification codes, etc.) only appear inside
 * the panel — never in the rail card or the focus-panel header.
 */
export function PhoneRenderer() {
  const [tab, setTab] = useState<Tab>("messages");
  const [messages, setMessages] = useState<Loadable<PhoneMessagesResponse>>({
    state: "loading",
  });

  const loadMessages = useCallback(() => {
    setMessages({ state: "loading" });
    void api.phone.messages(20).then(
      (v) => setMessages({ state: "ok", value: v }),
      (e) => {
        const { message, code } = errorMessage(e);
        setMessages({ state: "error", message, code });
      },
    );
  }, []);

  useEffect(() => {
    loadMessages();
  }, [loadMessages]);

  return (
    <article className="focus-phone">
      <header className="focus-phone-head">
        <h2>Phone</h2>
        <ProviderBadge messages={messages} />
      </header>

      <PermissionStrip messages={messages} />

      <nav className="focus-tabs" role="tablist" aria-label="Phone sections">
        <TabButton tab="messages" active={tab} onSelect={setTab}>
          Messages
        </TabButton>
        <TabButton tab="device" active={tab} onSelect={setTab}>
          Device
        </TabButton>
        <TabButton tab="compose" active={tab} onSelect={setTab}>
          Compose
        </TabButton>
      </nav>

      {tab === "messages" ? (
        <MessagesTab state={messages} />
      ) : tab === "device" ? (
        <DeviceTab />
      ) : (
        <ComposeTab onSent={loadMessages} />
      )}
    </article>
  );
}

function TabButton({
  tab,
  active,
  onSelect,
  children,
}: {
  tab: Tab;
  active: Tab;
  onSelect: (t: Tab) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active === tab}
      className={`focus-tab ${active === tab ? "active" : ""}`}
      onClick={() => onSelect(tab)}
    >
      {children}
    </button>
  );
}

function ProviderBadge({
  messages,
}: {
  messages: Loadable<PhoneMessagesResponse>;
}) {
  if (messages.state !== "ok") return null;
  const s = messages.value.status;
  if (s.provider === "none") {
    return <span className="rail-module-badge state-not-configured">not set up</span>;
  }
  if (s.provider === "mock") {
    return <span className="rail-module-badge state-mock">mock provider</span>;
  }
  return s.connected ? (
    <span className="rail-module-badge state-ready">{s.displayName}</span>
  ) : (
    <span className="rail-module-badge state-not-connected">{s.displayName} · offline</span>
  );
}

function PermissionStrip({
  messages,
}: {
  messages: Loadable<PhoneMessagesResponse>;
}) {
  if (messages.state !== "ok") return null;
  const perms = messages.value.status.permissions;
  if (perms.length === 0) return null;
  return (
    <ul className="focus-phone-perms" aria-label="Phone permissions">
      {perms.map((p: PhonePermissionState) => (
        <li key={p.id} className={p.granted ? "granted" : "denied"}>
          <span className="dot" aria-hidden="true" />
          {p.label}
        </li>
      ))}
    </ul>
  );
}

function MessagesTab({ state }: { state: Loadable<PhoneMessagesResponse> }) {
  if (state.state === "loading")
    return <p className="muted focus-empty">Loading messages…</p>;
  if (state.state === "error")
    return (
      <p className="error focus-empty" role="alert">
        {state.message}
      </p>
    );
  if (state.value.status.provider === "none") {
    return (
      <p className="muted focus-empty">
        No phone provider configured. Set <code>LABZ_SMS_PROVIDER</code> to
        enable.
      </p>
    );
  }
  if (state.value.messages.length === 0) {
    return <p className="muted focus-empty">No recent messages.</p>;
  }
  return (
    <ul className="focus-phone-messages">
      {state.value.messages.map((m) => (
        <MessageRow key={m.id} message={m} />
      ))}
    </ul>
  );
}

function MessageRow({ message }: { message: TextMessage }) {
  return (
    <li
      className={`focus-phone-message direction-${message.direction}${
        message.read === false ? " unread" : ""
      }`}
    >
      <div className="focus-phone-message-head">
        <span className="focus-phone-message-from">
          {message.contact.displayName ?? message.contact.phoneNumberMasked}
        </span>
        <time
          className="focus-phone-message-time"
          dateTime={message.receivedAt}
        >
          {formatTime(message.receivedAt)}
        </time>
      </div>
      <p className="focus-phone-message-body">
        {message.bodyPreview}
        {message.truncated ? "…" : ""}
      </p>
    </li>
  );
}

function DeviceTab() {
  const [device, setDevice] = useState<Loadable<PhoneDeviceStatusResponse>>({
    state: "loading",
  });
  const [location, setLocation] = useState<Loadable<PhoneLocationResponse>>({
    state: "loading",
  });
  const [apps, setApps] = useState<Loadable<PhoneAppsResponse>>({
    state: "loading",
  });

  useEffect(() => {
    let cancelled = false;
    void api.phone.deviceStatus().then(
      (v) => {
        if (!cancelled) setDevice({ state: "ok", value: v });
      },
      (e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setDevice({ state: "error", message, code });
      },
    );
    void api.phone.location().then(
      (v) => {
        if (!cancelled) setLocation({ state: "ok", value: v });
      },
      (e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setLocation({ state: "error", message, code });
      },
    );
    void api.phone.apps().then(
      (v) => {
        if (!cancelled) setApps({ state: "ok", value: v });
      },
      (e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setApps({ state: "error", message, code });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="focus-phone-device">
      <DeviceCard state={device} />
      <LocationCard state={location} />
      <AppsCard state={apps} />
    </div>
  );
}

function DeviceCard({ state }: { state: Loadable<PhoneDeviceStatusResponse> }) {
  const d: DeviceStatus | null =
    state.state === "ok" ? state.value.device ?? null : null;
  return (
    <section className="focus-card" aria-label="Device">
      <h3>Device</h3>
      {state.state !== "ok" ? (
        <p className="muted">Loading…</p>
      ) : !d ? (
        <p className="muted">Device status not available.</p>
      ) : (
        <dl className="focus-card-grid">
          <dt>Model</dt>
          <dd>{d.model ?? "—"}</dd>
          <dt>OS</dt>
          <dd>{d.osVersion ?? "—"}</dd>
          <dt>Battery</dt>
          <dd>
            {d.batteryPercent != null ? `${d.batteryPercent}%` : "—"} ·{" "}
            {d.batteryState}
          </dd>
          <dt>Network</dt>
          <dd>
            {d.onWifi ? "Wi-Fi" : ""}
            {d.onWifi && d.onCellular ? " + " : ""}
            {d.onCellular ? "Cellular" : ""}
            {!d.onWifi && !d.onCellular ? "Offline" : ""}
          </dd>
          <dt>DND</dt>
          <dd>{d.doNotDisturb ? "On" : "Off"}</dd>
          <dt>Last seen</dt>
          <dd>{d.lastSeenAt ? formatTime(d.lastSeenAt) : "—"}</dd>
        </dl>
      )}
    </section>
  );
}

function LocationCard({
  state,
}: {
  state: Loadable<PhoneLocationResponse>;
}) {
  return (
    <section className="focus-card" aria-label="Location">
      <h3>Location</h3>
      {state.state !== "ok" ? (
        <p className="muted">Loading…</p>
      ) : !state.value.location ? (
        <p className="muted">Location not shared.</p>
      ) : (
        <dl className="focus-card-grid">
          <dt>Where</dt>
          <dd>{state.value.location.coarseLabel}</dd>
          <dt>When</dt>
          <dd>{formatTime(state.value.location.capturedAt)}</dd>
          {state.value.location.accuracyMeters != null ? (
            <>
              <dt>Accuracy</dt>
              <dd>~{state.value.location.accuracyMeters} m</dd>
            </>
          ) : null}
        </dl>
      )}
    </section>
  );
}

function AppsCard({ state }: { state: Loadable<PhoneAppsResponse> }) {
  return (
    <section className="focus-card" aria-label="Apps">
      <h3>Recent apps</h3>
      {state.state !== "ok" ? (
        <p className="muted">Loading…</p>
      ) : state.value.apps.length === 0 ? (
        <p className="muted">No app data.</p>
      ) : (
        <ul className="focus-phone-apps">
          {state.value.apps.slice(0, 8).map((a: InstalledApp) => (
            <li key={a.id}>
              <span className="focus-phone-app-name">{a.name}</span>
              <span className="muted focus-phone-app-meta">
                {a.category ?? ""}
                {a.lastOpenedAt ? ` · ${formatTime(a.lastOpenedAt)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ComposeTab({ onSent }: { onSent: () => void }) {
  const [recipient, setRecipient] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SendMessageResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (sending) return;
    setError(null);
    setResult(null);
    setSending(true);
    try {
      const res = await api.phone.send({ toPhoneNumber: recipient, body });
      setResult(res);
      if (res.state === "sent" || res.state === "queued") {
        setBody("");
        onSent();
      }
    } catch (e) {
      setError(errorMessage(e).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="focus-phone-compose" onSubmit={onSubmit}>
      <label className="focus-field">
        <span>To</span>
        <input
          type="tel"
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="+14165551234"
          required
          maxLength={32}
          inputMode="tel"
        />
      </label>
      <label className="focus-field">
        <span>Message</span>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Plain text only."
          required
          maxLength={1600}
          rows={5}
        />
        <span className="muted focus-field-counter">
          {body.length} / 1600
        </span>
      </label>
      <div className="focus-phone-compose-actions">
        <button
          type="submit"
          className="primary"
          disabled={sending || !recipient || !body}
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
      {result ? (
        <p
          className={`focus-phone-compose-status state-${result.state}`}
          role="status"
        >
          {result.reason}
        </p>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}
