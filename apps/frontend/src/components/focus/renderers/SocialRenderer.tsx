import { useCallback, useEffect, useState } from "react";
import type {
  PublishResult,
  SocialDraft,
  SocialDraftsResponse,
  SocialFeedResponse,
  SocialMessagesResponse,
  SocialPlatform,
  SocialProviderStatus,
  SocialProviderStatusResponse,
} from "@labz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  instagram: "Instagram",
  x: "X",
  youtube: "YouTube",
};

type Tab = "feed" | "messages" | "compose";

/**
 * Social detail panel — opens in the Focus Panel when the operator
 * clicks a platform row in the Social rail card. Tabs:
 *
 *   - Feed:     recent posts on the connected account.
 *   - Messages: DMs / mentions where the platform exposes them.
 *   - Compose:  create a draft and publish (publish always requires
 *               an explicit click in this panel).
 *
 * Drafts are local-only until the operator hits Publish. Real-
 * platform publish currently returns `state: "blocked"` for any
 * platform that is not running the mock provider.
 */
export function SocialRenderer({ platform }: { platform: SocialPlatform }) {
  const [statuses, setStatuses] = useState<
    Loadable<SocialProviderStatusResponse>
  >({ state: "loading" });
  const [tab, setTab] = useState<Tab>("feed");

  useEffect(() => {
    let cancelled = false;
    void api.social
      .statuses()
      .then(
        (v) => {
          if (!cancelled) setStatuses({ state: "ok", value: v });
        },
        (e) => {
          if (cancelled) return;
          const { message, code } = errorMessage(e);
          setStatuses({ state: "error", message, code });
        },
      );
    return () => {
      cancelled = true;
    };
  }, []);

  const status: SocialProviderStatus | null =
    statuses.state === "ok"
      ? statuses.value.statuses.find((s) => s.platform === platform) ?? null
      : null;

  return (
    <article className="focus-social">
      <header className="focus-social-head">
        <h2>{PLATFORM_LABEL[platform]}</h2>
        <Badge status={status} />
      </header>

      {status ? <AccountStrip status={status} /> : null}

      <nav className="focus-tabs" role="tablist" aria-label="Social sections">
        <TabButton tab="feed" active={tab} onSelect={setTab}>
          Feed
        </TabButton>
        {status?.capabilities.canReadMessages ? (
          <TabButton tab="messages" active={tab} onSelect={setTab}>
            Messages
          </TabButton>
        ) : null}
        {status?.capabilities.canCreateDraft ? (
          <TabButton tab="compose" active={tab} onSelect={setTab}>
            Compose
          </TabButton>
        ) : null}
      </nav>

      {tab === "feed" ? (
        <FeedTab platform={platform} />
      ) : tab === "messages" ? (
        <MessagesTab platform={platform} />
      ) : (
        <ComposeTab platform={platform} status={status} />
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

function Badge({ status }: { status: SocialProviderStatus | null }) {
  if (!status) return null;
  const caps = status.capabilities;
  if (caps.requiresManualAuth) {
    return (
      <span className="rail-module-badge state-not-configured">
        needs auth
      </span>
    );
  }
  return caps.isConnected ? (
    <span className="rail-module-badge state-ready">connected</span>
  ) : (
    <span className="rail-module-badge state-not-connected">offline</span>
  );
}

function AccountStrip({ status }: { status: SocialProviderStatus }) {
  const account = status.account;
  if (!account) {
    return <p className="muted focus-social-account-empty">{status.note}</p>;
  }
  return (
    <div className="focus-social-account">
      <span className="focus-social-account-handle">
        @{account.handle}
      </span>
      <span className="muted">
        {account.followers != null
          ? `${account.followers.toLocaleString()} followers`
          : ""}
        {account.postCount != null
          ? ` · ${account.postCount.toLocaleString()} posts`
          : ""}
      </span>
      {account.profileUrl ? (
        <a
          className="focus-social-account-link"
          href={account.profileUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          open
        </a>
      ) : null}
    </div>
  );
}

function FeedTab({ platform }: { platform: SocialPlatform }) {
  const [state, setState] = useState<Loadable<SocialFeedResponse>>({
    state: "loading",
  });
  useEffect(() => {
    let cancelled = false;
    void api.social.feed(20).then(
      (v) => {
        if (cancelled) return;
        // The /feed endpoint mixes platforms; filter to the current one.
        const filtered: SocialFeedResponse = {
          ...v,
          posts: v.posts.filter((p) => p.platform === platform),
        };
        setState({ state: "ok", value: filtered });
      },
      (e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [platform]);

  if (state.state !== "ok")
    return <p className="muted focus-empty">Loading…</p>;
  if (state.value.posts.length === 0)
    return <p className="muted focus-empty">No recent posts.</p>;

  return (
    <ul className="focus-social-feed">
      {state.value.posts.map((p) => (
        <li key={p.id}>
          <div className="focus-social-post-head">
            <span>@{p.authorHandle}</span>
            <time dateTime={p.postedAt}>{formatTime(p.postedAt)}</time>
          </div>
          <p className="focus-social-post-body">
            {p.bodyPreview}
            {p.truncated ? "…" : ""}
          </p>
          {p.media.length > 0 ? (
            <p className="muted focus-social-post-media">
              {p.media.length} {p.media[0]?.kind === "video" ? "video" : "image"}
              {p.media.length > 1 ? "s" : ""}
            </p>
          ) : null}
          <div className="focus-social-post-meta">
            {p.likes != null ? <span>♥ {p.likes}</span> : null}
            {p.comments != null ? <span>💬 {p.comments}</span> : null}
            {p.shares != null ? <span>↻ {p.shares}</span> : null}
            <a
              href={p.url}
              target="_blank"
              rel="noreferrer noopener"
              className="focus-social-post-link"
            >
              open
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

function MessagesTab({ platform }: { platform: SocialPlatform }) {
  const [state, setState] = useState<Loadable<SocialMessagesResponse>>({
    state: "loading",
  });
  useEffect(() => {
    let cancelled = false;
    void api.social.messages(20).then(
      (v) => {
        if (cancelled) return;
        setState({
          state: "ok",
          value: {
            ...v,
            messages: v.messages.filter((m) => m.platform === platform),
          },
        });
      },
      (e) => {
        if (cancelled) return;
        const { message, code } = errorMessage(e);
        setState({ state: "error", message, code });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [platform]);
  if (state.state !== "ok")
    return <p className="muted focus-empty">Loading…</p>;
  if (state.value.messages.length === 0)
    return <p className="muted focus-empty">Inbox empty.</p>;
  return (
    <ul className="focus-social-messages">
      {state.value.messages.map((m) => (
        <li
          key={m.id}
          className={m.read === false ? "unread" : undefined}
        >
          <div className="focus-social-message-head">
            <span>@{m.fromHandle}</span>
            <time dateTime={m.receivedAt}>{formatTime(m.receivedAt)}</time>
          </div>
          <p>{m.bodyPreview}</p>
        </li>
      ))}
    </ul>
  );
}

function ComposeTab({
  platform,
  status,
}: {
  platform: SocialPlatform;
  status: SocialProviderStatus | null;
}) {
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState<SocialDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PublishResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Loadable<SocialDraftsResponse>>({
    state: "loading",
  });

  const reloadDrafts = useCallback(() => {
    void api.social.drafts().then(
      (v) => setDrafts({ state: "ok", value: v }),
      (e) => {
        const { message, code } = errorMessage(e);
        setDrafts({ state: "error", message, code });
      },
    );
  }, []);

  useEffect(() => {
    reloadDrafts();
  }, [reloadDrafts]);

  const onSaveDraft = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.social.createDraft({ platform, body });
      setDraft(res.draft);
      setBody("");
      reloadDrafts();
    } catch (e) {
      setError(errorMessage(e).message);
    } finally {
      setBusy(false);
    }
  };

  const onPublish = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.social.publish(id);
      setResult(res);
      reloadDrafts();
    } catch (e) {
      setError(errorMessage(e).message);
    } finally {
      setBusy(false);
    }
  };

  const platformDrafts =
    drafts.state === "ok"
      ? drafts.value.drafts.filter((d) => d.platform === platform)
      : [];
  const canPublish =
    status?.capabilities.canPublishText ||
    status?.capabilities.canPublishImage ||
    status?.capabilities.canPublishVideo;

  return (
    <div className="focus-social-compose">
      <form onSubmit={onSaveDraft}>
        <label className="focus-field">
          <span>New draft</span>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={`Compose for ${PLATFORM_LABEL[platform]}…`}
            maxLength={5000}
            rows={5}
            required
          />
          <span className="muted focus-field-counter">{body.length} / 5000</span>
        </label>
        <div className="focus-social-compose-actions">
          <button type="submit" disabled={busy || !body.trim()}>
            Save draft
          </button>
        </div>
      </form>

      {draft ? (
        <p className="muted">Draft saved.</p>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {result ? (
        <p className={`focus-phone-compose-status state-${result.state}`}>
          {result.reason}
        </p>
      ) : null}

      <section className="focus-card">
        <h3>Drafts</h3>
        {platformDrafts.length === 0 ? (
          <p className="muted">No drafts.</p>
        ) : (
          <ul className="focus-social-drafts">
            {platformDrafts.map((d) => (
              <li key={d.id}>
                <div className="focus-social-draft-body">{d.body}</div>
                <div className="focus-social-draft-actions">
                  <span className="muted">
                    {d.published ? "Published" : "Draft"}
                  </span>
                  {!d.published ? (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => onPublish(d.id)}
                      disabled={busy || !canPublish}
                      title={
                        canPublish
                          ? "Publish this draft."
                          : "Publishing is not available on this platform yet."
                      }
                    >
                      Publish
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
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
