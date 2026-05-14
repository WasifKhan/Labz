# Waz Home Layout — Horizontal Command Center

**Status:** Active. Governs the home-page architecture. Companion to
the constitutional rule in
[root `CLAUDE.md` §13](../../CLAUDE.md#13-home-screen-layout-constitution).

---

## 1. Why this exists

The Waz home page is a **personal AI operating system surface**, not a
SaaS dashboard. It is used in a maximized browser on a wide screen,
the same way a user would treat a primary monitor. The product's
spatial metaphor — Waz at the center, modules within reach — is the
thing that makes Waz feel different from a webpage.

The rule below exists because the natural drift of a React app with
many data sources is a long vertical feed (`<header>` + N panels in a
column). That drift would erase the product. The home page must
resist it.

## 2. Anatomy

```
┌──────────────────────────────────────────────────────────────────────┐
│ TopBar (collapsed: brand mark + optional attention pill)             │
├──────────────────────────────────────────────────────────────────────┤
│ ConfigErrorBanner (only when required integrations broken)          │
├────────────────┬────────────────────────────────┬────────────────────┤
│   LEFT RAIL    │   WAZ HEADER (persistent)      │    RIGHT RAIL      │
│  modules       │   orb · command input · voice  │   modules          │
│  stacked       │   reply line (optional)        │   stacked          │
│  vertically    │                                │   vertically       │
│  inside this   │   ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄    │   inside this      │
│  column,       │                                │   column,          │
│  overflow-y    │     FOCUS PANEL                │   overflow-y       │
│  is local      │   active item rendered by      │   is local         │
│  to the rail   │   the kind's renderer; idle    │   to the rail      │
│                │   = calm decorative orb        │                    │
└────────────────┴────────────────────────────────┴────────────────────┘
```

Grid (CSS): three columns sized
`minmax(280, 0.9fr) minmax(560, 1.6fr) minmax(300, 1fr)`. The page
itself does not scroll (`html, body { overflow: hidden }` via
`.waz-home`'s `overflow: hidden`); each rail manages its own vertical
overflow.

The central column is a flex column whose first child is the
**Waz header** (`waz-header`) and whose second child is the
**Focus Panel** (`focus-panel`). The Waz header is always visible:
there is no "Back to Waz" navigation pattern. Opened content (an
email, a calendar event, a job posting, a draft, a sub-flow) renders
inside the Focus Panel below Waz, never displacing him.

## 3. The Waz header

`apps/frontend/src/components/command/WazHeader.tsx` is the always-on
command surface. It contains:

- **WazPresence orb** (size 56) — visualises the agent state
  (`idle`, `thinking`, `listening`, `speaking`, `attention`, `error`).
- **Command input** (textarea, single-line on render) — typed input
  is parsed by `command/parser.ts` and routed by `WazHeader.dispatch()`.
- **Voice mic button** — opt-in Web Speech API. Rendered only when the
  platform exposes `SpeechRecognition` / `webkitSpeechRecognition`.
- **Send button** — submits the current input.
- **Reply line** (compact, optional) — surfaces chat responses,
  errors, and transient state hints (`thinking…`, `listening…`).

The header does not carry helper microcopy ("Speak to Waz",
"Ask Waz anything", "Press Enter to send", "Audio"). Waz is
personal software for Wasif — the interface assumes he knows what
the inputs do.

### Command-first interaction

Three input modes share one dispatch path:

| Mode               | Trigger                                  |
|--------------------|------------------------------------------|
| Typed text         | Type into the textarea, press Enter.     |
| Voice (mic)        | Click the mic, speak, recognition fires. |
| Programmatic       | `dispatch()` called internally.          |

`command/parser.ts` produces a `CommandIntent`:

- `{ kind: "action", action }` — operate on the currently-focused
  item (`draft`, `send`, `apply`, `cancel`). Only when something is
  focused; otherwise the input falls back to `chat`.
- `{ kind: "open", focusKind, query }` — find an item by kind +
  free-text query in the rail-registered search index and set focus.
- `{ kind: "clear" }` — clear the active focus.
- `{ kind: "chat", text }` — fallback; sent to `/api/chat`.
- `{ kind: "noop" }` — empty input.

### Active-context handler registry

The Focus Panel's currently-mounted renderer registers handlers via
`useCommand().registerHandlers({...})`. Today's registered handlers:

| Renderer                  | `draft` | `send` | `apply` | `cancel` |
|---------------------------|---------|--------|---------|----------|
| `GmailMessageRenderer`    |   ✓     |   ✓    |         |   ✓      |
| `JobRenderer`             |         |        |   ✓     |          |

The header's `dispatch()` reads the registry at command time, so
"send the email" while a Gmail message is focused triggers that
renderer's `onSend()`. The renderer is the **source of truth** for
each action — the header never duplicates state. When no handler is
registered for the intent, the input falls through to chat so Waz
can explain ("there's no draft to send right now").

### Rail entry registry

Rail modules register the items they currently display via
`useCommand().registerEntries(kind, [{ id, label }, ...])`. This is
what makes commands like "open my calendar event with John" or
"show the job details" work without separate keyboard navigation.
The parser's `findEntry` resolves the query against labels (exact >
prefix > substring > word-overlap), and the header sets focus to the
match.

### Voice responses

`apps/frontend/src/lib/voice.ts` is a small abstraction over the
browser's `SpeechSynthesis`. Renderers `speak()` short utterances
after meaningful state changes — never narration:

| Event                                        | Utterance              |
|----------------------------------------------|------------------------|
| `GmailMessageRenderer` draft prepared        | "Draft created."       |
| `GmailMessageRenderer` send succeeded        | "Email sent."          |
| `GmailMessageRenderer` send failed           | "That failed."         |
| `JobRenderer` apply succeeded                | "Application started." |
| `JobRenderer` apply failed                   | "That failed."         |
| `WazHeader` chat reply (when TTS supported)  | first ~240 chars       |

Voice selection prefers an English voice whose platform name maps to
a deeper / masculine timbre (Daniel, Alex, Fred, Aaron, Bruce, Reed,
Liam, Tom, Guy, …). Pitch is dropped slightly. The provider can be
swapped later — the public API (`speak`, `voiceAvailable`,
`cancelSpeech`) is intentionally narrow.

TTS is best-effort: every error is swallowed; missing support is a
silent no-op. The UI never blocks on voice.

## 4. The Focus Panel

The Focus Panel (`apps/frontend/src/components/focus/FocusPanel.tsx`)
is the content surface beneath the Waz header. It is **generic** — it
knows nothing about Gmail, Calendar, Drive, Jobs, Banking, or any
other module.

### State

The active selection lives in a single React context
(`useFocus()` in `apps/frontend/src/components/focus/context.tsx`):

```ts
type FocusSelection =
  | { kind: "gmail-message";  id: string }
  | { kind: "calendar-event"; id: string }
  | { kind: "drive-file";     id: string }
  | { kind: "job";            id: string; payload?: CanonicalJob }
  | { kind: "bank-account";   id: string; payload?: BankAccount }
  | { kind: "approval";       id: string; payload?: ApprovalRequest };
```

`FocusState = FocusSelection | null`. `null` is the idle state and
renders a calm, decorative WazPresence orb (no helper copy) inside
the panel body. Clearing focus (Escape, or a `clear` command) brings
the panel back to idle — but Waz never leaves the screen because the
header above is the permanent home for the agent.

### Renderers

`apps/frontend/src/components/focus/registry.tsx` maps each kind to a
lazy-loaded component:

```ts
case "gmail-message":  return <GmailMessageRenderer  messageId={id} />;
case "job":            return <JobRenderer canonicalId={id} job={payload} />;
…
```

Each renderer:
- Knows how to fetch its own detail (or accepts the payload the module
  already has).
- Owns its own state (loading / error / loaded / sub-flows like the
  Gmail reply UI).
- Optionally registers command handlers (see §3) and emits voice on
  meaningful state changes (see §3).
- Renders into the Focus Panel's body. Nothing about the panel chrome
  or layout is the renderer's responsibility.

### Adding a new renderer

1. Create `apps/frontend/src/components/focus/renderers/<MyRenderer>.tsx`.
2. Add the new kind to `FocusKind` and the union in
   `apps/frontend/src/components/focus/types.ts`.
3. Add a `case` in `pickRenderer()` in `registry.tsx`.
4. If the renderer has actionable buttons, register handlers via
   `useCommand().registerHandlers(...)` and speak short utterances on
   success / failure.

No edits to `FocusPanel.tsx`, `WazHeader.tsx`, or `App.tsx` are
required.

## 5. Rail modules

A rail module is a compact, glanceable panel that lives in either the
left or right rail. Today's modules:

| Module     | File                                                          | Rail   | Click dispatches                |
|------------|---------------------------------------------------------------|--------|---------------------------------|
| Identity   | `components/App.tsx` (`IdentityStrip`)                       | Left   | (informational)                 |
| Google     | `components/GoogleWorkspace.tsx` (`GoogleRails`)              | Left   | `gmail-message` / `calendar-event` / `drive-file` |
| Jobs       | `components/modules/JobsModule.tsx`                          | Right  | `job`                           |
| Finance    | `components/modules/FinanceModule.tsx`                       | Right  | `bank-account`                  |
| Approvals  | `components/modules/ApprovalsModule.tsx`                     | Right  | `approval` *(via the inbox)*    |

### Contract a rail module follows

```tsx
import { useFocus, isFocused } from "../focus/context";
import { useCommand } from "../command/context";

export function MyModule() {
  const { focus, toggleFocus } = useFocus();
  const { registerEntries } = useCommand();
  // … fetch list data …

  // Make items addressable from typed/voice commands.
  useEffect(() => {
    return registerEntries(
      "my-kind",
      items.map((it) => ({ id: it.id, label: it.searchableLabel })),
    );
  }, [registerEntries, items]);

  return (
    <section className="rail-module" aria-label="MyModule">
      <header className="rail-module-head"><h3>My Module</h3></header>
      <div className="rail-module-body">
        <ul className="rail-module-list">
          {items.map((item) => {
            const sel = { kind: "my-kind" as const, id: item.id };
            return (
              <li key={item.id}>
                <button
                  className={`rail-module-item ${isFocused(focus, sel) ? "active" : ""}`}
                  onClick={() => toggleFocus(sel)}
                >
                  <span className="rail-module-item-primary">{item.title}</span>
                  <span className="rail-module-item-secondary">{item.subtitle}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
```

### Adding a new rail module

1. Implement `components/modules/<MyModule>.tsx` using the contract
   above.
2. Add a renderer for the kind(s) it dispatches (see §4).
3. Drop the new module into `App.tsx`'s left or right rail.

Rails are unordered lists conceptually. If the right rail starts to
host more than ~4 modules in practice, it should grow a **tab strip**
or **collapsible group headers** rather than an even longer scroll
column — but the page-level rule (no body scroll) still applies.

## 6. Forbidden patterns

These are constitutional violations
(root [`CLAUDE.md` §13.8](../../CLAUDE.md#13-home-screen-layout-constitution)):

- A `body { overflow-y: auto }` home page.
- A "stacked dashboard" where each module owns a full-width row.
- A module-specific detail panel (e.g. "Google details on the right")
  outside the Focus Panel.
- A layout that requires a new vertical row each time a module is
  added.
- Brittle hard-coded N-panel grids that can't accept N+1.
- **Reintroducing "Back to Waz" navigation.** Waz is persistent at
  the top of the workspace; opened content renders beneath the
  header. A "go back to the Waz page" affordance is a category
  error.
- **Onboarding microcopy on the home page.** Waz is personal
  software for Wasif; the interface assumes he knows what each
  surface is. "Speak to Waz", "Ask Waz anything", and similar
  helper text do not belong here.
- **Verbose voice narration.** Voice utterances are short
  acknowledgements after meaningful state changes — never
  step-by-step commentary.

A change that turns the home screen into a vertical feed, introduces
a parallel "details panel" outside the Focus Panel, restores a
"Back to Waz" pattern, or adds onboarding microcopy must be rejected
at code review.

## 7. Responsive degradation

Primary design target: **desktop / maximized browser, ≥ 1280×800**.

The single allowed breakpoint
(`apps/frontend/src/styles.css` `@media (max-width: 1100px)`) drops
the layout to a single column — rails stack below the focus panel,
the page is allowed to scroll. Below 1100px we admit the design is
degraded, not optimal.

Adding new breakpoints between 1100px and ≥ 1280px is allowed only if
they preserve the horizontal-dominance feel. Hiding rails entirely
on medium screens is allowed if they reappear above 1280px.

## 8. Open questions / not-yet-built

- **Module-rail keyboard navigation.** A keyboard-only focus cycle
  through rails → focus panel → top bar would make the layout fully
  accessible. Out of scope for the foundation pass.
- **Right-click contextual menus on rail items.** The constitution
  allows them (overlays > new sections); none are implemented yet.
- **Drag-to-reorder rail modules.** Allowed in principle; needs a
  preference store before it's worth building.
- **Server-side TTS.** Today voice uses the browser's
  `SpeechSynthesis`. A higher-quality, consistent voice would route
  through the backend; the `lib/voice.ts` abstraction is intentionally
  narrow so swapping the provider is a one-file change.
- **Multi-language command parser.** Today's parser is English-only.
  Adding Spanish / Urdu / etc. is feasible; not scoped.
