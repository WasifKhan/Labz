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
│   LEFT RAIL    │         FOCUS PANEL            │    RIGHT RAIL      │
│  modules       │    central interaction /       │   modules          │
│  stacked       │    viewing surface             │   stacked          │
│  vertically    │                                │   vertically       │
│  inside this   │  idle:     Waz presence + chat │   inside this      │
│  column,       │  selected: rendered by the     │   column,          │
│  overflow-y    │            kind's renderer     │   overflow-y       │
│  is local      │            from the registry   │   is local         │
│  to the rail   │                                │   to the rail      │
└────────────────┴────────────────────────────────┴────────────────────┘
```

Grid (CSS): three columns sized
`minmax(280, 0.9fr) minmax(560, 1.6fr) minmax(300, 1fr)`. The page
itself does not scroll (`html, body { overflow: hidden }` via
`.waz-home`'s `overflow: hidden`); each rail manages its own vertical
overflow.

## 3. The Focus Panel

The Focus Panel (`apps/frontend/src/components/focus/FocusPanel.tsx`)
is the central interaction / viewing surface. It is **generic** — it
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
shows Waz presence + chat.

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
- Renders into the Focus Panel's body. Nothing about the panel chrome
  or layout is the renderer's responsibility.

### Adding a new renderer

1. Create `apps/frontend/src/components/focus/renderers/<MyRenderer>.tsx`.
2. Add the new kind to `FocusKind` and the union in
   `apps/frontend/src/components/focus/types.ts`.
3. Add a `case` in `pickRenderer()` in `registry.tsx`.

No edits to `FocusPanel.tsx` or `App.tsx` are required.

## 4. Rail modules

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

export function MyModule() {
  const { focus, toggleFocus } = useFocus();
  // … fetch list data …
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
2. Add a renderer for the kind(s) it dispatches (see §3).
3. Drop the new module into `App.tsx`'s left or right rail:
   ```tsx
   <aside className="waz-rail waz-rail-right">
     <JobsModule />
     <FinanceModule />
     <MyModule />     {/* ← here */}
     <ApprovalsModule />
   </aside>
   ```

Rails are unordered lists conceptually. If the right rail starts to
host more than ~4 modules in practice, it should grow a **tab strip**
or **collapsible group headers** rather than an even longer scroll
column — but the page-level rule (no body scroll) still applies.

## 5. Forbidden patterns

These are constitutional violations
(root [`CLAUDE.md` §13.8](../../CLAUDE.md#13-home-screen-layout-constitution)):

- A `body { overflow-y: auto }` home page.
- A "stacked dashboard" where each module owns a full-width row.
- A module-specific detail panel (e.g. "Google details on the right")
  outside the Focus Panel.
- A layout that requires a new vertical row each time a module is
  added.
- Brittle hard-coded N-panel grids that can't accept N+1.

If a feature genuinely cannot fit:
- Put detail in the Focus Panel.
- Put glanceable data in a rail module.
- For modal or transient flows, use a popover / drawer / contextual
  menu — not a new page section.

A change that turns the home screen into a vertical feed, or
introduces a parallel "details panel" outside the Focus Panel, must
be rejected at code review.

## 6. Responsive degradation

Primary design target: **desktop / maximized browser, ≥ 1280×800**.

The single allowed breakpoint
(`apps/frontend/src/styles.css` `@media (max-width: 1100px)`) drops
the layout to a single column — rails stack below the focus panel,
the page is allowed to scroll. Below 1100px we admit the design is
degraded, not optimal.

Adding new breakpoints between 1100px and ≥ 1280px is allowed only if
they preserve the horizontal-dominance feel. Hiding rails entirely
on medium screens is allowed if they reappear above 1280px.

## 7. Open questions / not-yet-built

- **Module-rail keyboard navigation.** A keyboard-only focus cycle
  through rails → focus panel → top bar would make the layout fully
  accessible. Out of scope for the foundation pass.
- **Right-click contextual menus on rail items.** The constitution
  allows them (overlays > new sections); none are implemented yet.
- **Persistent focus across reloads.** The current focus state is
  per-session. URL-hash sync (`#focus=job:cj-…`) is a small follow-up.
- **Drag-to-reorder rail modules.** Allowed in principle; needs a
  preference store before it's worth building.
