import { useEffect, useState } from "react";
import type { PeopleListResponse, PersonSummary } from "@waz/contracts";

import { api, errorMessage, type Loadable } from "../../../lib/api";

/**
 * People-memory roster (ADR-0034).
 *
 * Read-only inspection surface over `GET /api/people`. Groups the
 * roster into friends / family / other and renders the public
 * summary fields — canonical name, relationship category,
 * relationship summary, aliases, traits, and any per-person safety
 * notes. The chat-system-prompt material (joking / private /
 * serious packets) is intentionally NOT returned by the endpoint
 * and never shown here.
 */
export function PeopleRenderer() {
  const [state, setState] = useState<Loadable<PeopleListResponse>>({ state: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ state: "loading" });
    void api.people.list().then(
      (v) => {
        if (!cancelled) setState({ state: "ok", value: v });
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
  }, []);

  return (
    <article className="focus-people" aria-labelledby="focus-people-title">
      <header className="focus-people-head">
        <h2 id="focus-people-title">People we know</h2>
        <p className="focus-people-sub">
          Shared identity language — &ldquo;our friend&rdquo;, &ldquo;our
          cousin&rdquo;. Friend-group banter is fine; family is warm by
          default. Ask seriously to drop the jokes.
        </p>
      </header>

      {state.state === "loading" && (
        <div className="focus-people-loading" role="status">
          Loading roster…
        </div>
      )}

      {state.state === "error" && (
        <div className="focus-people-error" role="alert">
          Couldn&apos;t load roster: {state.message}
        </div>
      )}

      {state.state === "ok" && <PeopleBody value={state.value} />}
    </article>
  );
}

function PeopleBody({ value }: { value: PeopleListResponse }) {
  const friends = value.people.filter((p) => p.group === "friends");
  const family = value.people.filter((p) => p.group === "family");
  const others = value.people.filter((p) => p.group === "other");

  return (
    <div className="focus-people-body">
      <Section
        id="people-friends"
        title="Friend group"
        empty="No friends in the registry yet."
        people={friends}
      />
      <Section
        id="people-family"
        title="Family"
        empty="No family in the registry yet."
        people={family}
      />
      {others.length > 0 && (
        <Section id="people-other" title="Other" empty="" people={others} />
      )}
      <footer className="focus-people-foot">
        {value.count} loaded · roster is hand-curated in the registry.
      </footer>
    </div>
  );
}

function Section({
  id,
  title,
  empty,
  people,
}: {
  id: string;
  title: string;
  empty: string;
  people: PersonSummary[];
}) {
  if (people.length === 0 && !empty) return null;
  return (
    <section className="focus-people-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {people.length === 0 ? (
        <p className="focus-people-empty">{empty}</p>
      ) : (
        <ul className="focus-people-list">
          {people.map((p) => (
            <PersonRow key={p.id} person={p} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PersonRow({ person }: { person: PersonSummary }) {
  const aliasLabel = person.aliases
    .filter((a) => a.toLowerCase() !== person.canonicalName.toLowerCase())
    .slice(0, 4)
    .join(", ");
  return (
    <li className="focus-people-row">
      <div className="focus-people-row-head">
        <span className="focus-people-name">{person.canonicalName}</span>
        <span className="focus-people-tag">{person.relationshipCategory}</span>
      </div>
      <p className="focus-people-summary">{person.relationshipSummary}</p>
      {aliasLabel && (
        <p className="focus-people-aliases">
          <span className="focus-people-label">also called</span> {aliasLabel}
        </p>
      )}
      {person.traits.length > 0 && (
        <p className="focus-people-traits">
          <span className="focus-people-label">indirect-lookup traits</span>{" "}
          {person.traits.join(", ")}
        </p>
      )}
      {person.safety.length > 0 && (
        <ul className="focus-people-safety">
          {person.safety.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
