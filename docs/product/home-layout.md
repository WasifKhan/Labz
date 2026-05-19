# Labz Home Layout — Horizontal Command Center

**Status:** Active. Governs the home-page architecture. Companion to
the constitutional rule in
[root `CLAUDE.md` §13](../../CLAUDE.md#13-home-screen-layout-constitution).

---

## 1. Why this exists

The Labz home page is a **personal AI operating system surface**, not a
SaaS dashboard. Labz is AI Labeeb; the surface is where real Labeeb works
with his AI replica / delegate. It is used in a maximized browser on a
wide screen, the same way a user would treat a primary monitor. The
product's spatial metaphor — Labz at the center, modules within reach —
is the thing that makes Labz feel different from a webpage.

The rule below exists because the natural drift of a React app with
many data sources is a long vertical feed (`<header>` + N panels in a
column). That drift would erase the product. The home page must
resist it.

## 2. Anatomy

```
┌──────────────────────────────────────────────────────────────────────┐
│ TopBar (brand mark + attention pill + clock/weather/identity)        │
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
`.labz-home`'s `overflow: hidden`); each rail manages its own vertical
overflow.

The central column is a flex column whose first child is the
**Labz header** (`labz-header`) and whose second child is the
**Focus Panel** (`focus-panel`). The Labz header is always visible:
there is no "Back to Labz" navigation pattern. Opened content (an
email, a calendar event, a job posting, a draft, a sub-flow) renders
inside the Focus Panel below Labz, never displacing him.

## 3. The Labz header

`apps/frontend/src/components/command/LabzHeader.tsx` is the always-on
command surface. It contains:

- **LabzPresence orb** (size 56) — visualises the agent state
  (`idle`, `thinking`, `listening`, `speaking`, `attention`, `error`).
- **Command input** (textarea, single-line on render) — typed input
  is parsed by `command/parser.ts` and routed by `LabzHeader.dispatch()`.
- **Voice mic button** — opt-in Web Speech API. Rendered only when the
  platform exposes `SpeechRecognition` / `webkitSpeechRecognition`.
  On click, ADR-0032 runs a short local voice-similarity check in
  parallel with recognition before the transcript can enter command
  parsing or chat. ADR-0033 also starts passive recognition while the
  command center is visible; only transcripts directly addressed to
  Labz and shaped like prompts become candidates.
- **Send button** — submits the current input.
- **Reply line** (compact, optional) — surfaces chat responses,
  errors, and transient state hints (`thinking…`, `listening…`).

The header does not carry helper microcopy ("Speak to Labz",
"Ask Labz anything", "Press Enter to send", "Audio"). Labz is AI Labeeb
and personal software for real Labeeb — the interface assumes he knows
what the inputs do.

### Appearance system

The command center has an app-wide appearance provider:

- **Dark mode is the default** and remains the primary Labz command-
  center experience.
- **Light mode is first-class** and uses explicit surface/text/border
  tokens rather than a quick inversion.
- **LabzBall visual themes** are selectable color families. Each
  selected family owns a dark and light token pair so the selected
  identity color survives mode changes while adapting to the active
  app mode.
- **Orbit speed** is a bounded local UI preference. It adjusts the
  orbital fragment systems together and must continue to respect
  `prefers-reduced-motion`.

These are local appearance preferences, not personal-memory facts.
They are persisted in browser storage via the frontend appearance
provider, and new LabzBall color families should be added through the
central LabzBall token list rather than scattered CSS overrides.

### Wakeup greeting

On first load Labz greets Labeeb with a short, warm, slightly
spontaneous line ("Morning, Labeeb. I've got the dashboard warmed
up.") rendered in the reply slot — the same compact area chat
responses use, so the greeting never adds a new vertical row to the
home page (root [`CLAUDE.md`](../../CLAUDE.md) §13).

Implementation lives in [`apps/frontend/src/lib/greeting.ts`](../../apps/frontend/src/lib/greeting.ts):

```
generateWakeupGreeting(context) → { message, category, shouldSpeak, debug }
```

The header generates one greeting per mount (a `useEffect` with no
deps), stores it as a new `Reply` variant `{ kind: "greeting" }`,
and clears it the moment the user types the first character. It
does **not** auto-time out — the greeting is dismissed by
engagement, not by a timer.

`GreetingContext` is intentionally a loose bag the caller fills
with whatever it has on hand. Today the caller is
[`useWakeupGreeting`](../../apps/frontend/src/lib/useWakeupGreeting.ts)
— a hook called once from `App.tsx` that races four lightweight
fetches (Gmail unread count, next calendar event, available jobs,
pending approvals) against an **800ms cap**:

- whichever finishes first — all four resolving or the timeout
  firing — triggers `generateWakeupGreeting()` with whatever data
  arrived.
- Fetch errors are deliberately swallowed; a failed approvals
  call must not block or change the greeting.
- The greeting is generated **exactly once per mount**.
  Late-arriving data is discarded, and `LabzHeader` ignores prop
  changes after the first non-null greeting — the wakeup line
  must not flicker as data streams in.
- The hook accepts `skipFetches: true` (e.g., when the backend is
  known-down) to commit synchronously from the base context.

The 800ms cap is a deliberate trade between "feels alive" and
"feels contextual". On a slow connection the greeting falls back
to a time/date template; that's the desired degradation, not a
bug.

Categories the picker can choose from:

| Category          | When it fires                                                            |
|-------------------|--------------------------------------------------------------------------|
| `welcome`         | always available                                                         |
| `time-of-day`     | always available — morning / afternoon / evening / late-night templates  |
| `day-of-week`     | always available — Friday / weekend / Monday flavors                     |
| `date-fact`       | only on a hand-curated `MM-DD` (Pi Day, New Year's, …); never invented   |
| `app-state`       | only when the caller supplied a non-zero hint                            |
| `calm-state`      | only when the caller supplied hints and they were all zero               |
| `current-context` | only when `context.currentContext` is supplied by a verified provider    |

#### Safety rule — no fake news

`generateWakeupGreeting` **must not** generate any claim about
world events on its own. The only path to a "current context" line
is via `context.currentContext` (a `{ text, fetchedAt }` payload),
and there is **no provider supplying it today**. Adding one
requires:

1. A real upstream data source (news feed, calendar of
   fact-checked summaries, etc.) — not the LLM.
2. Freshness metadata on every record (`fetchedAt`).
3. Conservative, factual framing — no sensational language.
4. Graceful fallback to date/time/local-app-state when the provider
   is unavailable.

The unit test
[`apps/frontend/src/lib/greeting.test.ts`](../../apps/frontend/src/lib/greeting.test.ts)
asserts that under 200 random seeds the generator never produces a
`current-context` line without a provider, and never mentions wars,
elections, headlines, attacks, or markets.

#### Voice

If the platform exposes Web Speech TTS, the greeting is spoken **at
most once per browser session**. A module-level latch in
`LabzHeader.tsx` (`wakeupSpoken`) survives React StrictMode double-
mounts and Vite hot-reloads so dev iteration doesn't produce
repeated utterances. Voice is gated on
`document.visibilityState !== "hidden"` so a backgrounded tab on
startup doesn't talk to an empty room. The voice abstraction itself
is the Voice Agent in `lib/voice/` — same module every other short
utterance goes through.

#### Adding a new template or category

1. Add the line(s) to the matching bank function in `greeting.ts`
   (`welcomeLines`, `timeOfDayLines`, `dayOfWeekLines`, …) or push
   a new `Candidate` in `generateWakeupGreeting` with a sensible
   weight.
2. If you add a `Candidate`, gate it on a `context` flag — never
   let a new category fire when its precondition is missing.
3. Add a test that proves the new category appears at least once
   under N seeds, and that no other context produces it.

### Command-first interaction

Three input modes share one dispatch path:

| Mode               | Trigger                                  |
|--------------------|------------------------------------------|
| Typed text         | Type into the textarea, press Enter.     |
| Voice (passive)    | Address Labz by name, speak a prompt, voice gate passes. |
| Voice (mic)        | Click the mic, speak, voice gate passes, recognition fires. |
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
registered for the intent, the input falls through to chat so Labz
can explain ("there's no draft to send right now").

### Active-context provider (ADR-0015)

Renderers can additionally publish a structured snapshot of *what
the user is looking at* via `useCommand().registerActiveContext(getter)`.
The getter is called at command time and returns an
`ActiveContextDescriptor`:

```ts
type ActiveContextDescriptor =
  | { kind: "gmail-message-draft"; messageId; hasDraft; draftBody;
      recipientAddress; subject; threadId; onModify(hint) }
  | { kind: "gmail-message-view";  messageId; subject; onModify? }
  | { kind: "job"; canonicalId; title; company; supports; onModify? }
  | { kind: "generic"; label; onModify? };
```

The Labz parser uses this in two ways:

- When an `onModify` is present, natural-language instructions that
  aren't recognised verbs (`make it more concise`, `say I only want
  roles above 250K CAD`) route to `onModify(hint)` instead of the
  chat fallback. The renderer is responsible for translating the
  hint into the right backend call and updating its own state.
- When a `save_preference` phrase matches, the orchestrator persists
  the preference via `/api/preferences` and, if `onModify` is
  registered, also forwards the hint so the visible widget reflects
  the new preference immediately.

| Renderer                  | `draft` | `send` | `apply` | `cancel` | `onModify` |
|---------------------------|---------|--------|---------|----------|------------|
| `GmailMessageRenderer`    |   ✓     |   ✓    |         |   ✓      |     ✓      |
| `JobRenderer`             |         |        |   ✓     |          |            |

Adding a new modifiable surface is two lines: register a getter that
returns the descriptor, and implement the `onModify(hint)` callback.

### Rail entry registry

Rail modules register the items they currently display via
`useCommand().registerEntries(kind, [{ id, label }, ...])`. This is
what makes commands like "open my calendar event with John" or
"show the job details" work without separate keyboard navigation.
The parser's `findEntry` resolves the query against labels (exact >
prefix > substring > word-overlap), and the header sets focus to the
match.

### Voice responses

Voice is owned by the **Voice Agent** in
`apps/frontend/src/lib/voice/`. It is the single source of truth for
how Labz sounds — provider-agnostic profile + adapter pattern.
**ADR-0020** (superseded by **ADR-0029**) pins neural TTS
(`POST /api/voice/speak`) as the active adapter via
`ServerTtsAdapter`. The backend resolver picks the provider from
credentials: **ElevenLabs** when `ELEVENLABS_API_KEY` is set (the
default), **OpenAI** otherwise; `LABZ_TTS_PROVIDER=openai|elevenlabs`
forces a specific provider. Web Speech remains shipped as the silent
fallback when the backend is unreachable, the selected provider's
key is unset, or the operator forces `VITE_VOICE_ADAPTER=web-speech`.

Voice output is a required startup capability. Labz must not complete
startup into the command center unless the practical playback path has
been validated as working, or the user is placed into a clear voice
permission / recovery flow. Localhost may optimistically start with
app-level voice permissions granted, but browser and OS restrictions
still win: autoplay, permissions-policy, provider, and playback
failures must be surfaced explicitly instead of being treated as a
silent enhancement failure.

The agent's responsibilities:

- Hold the active `VoiceProfile` (the Labz vocal character — chill,
  laid-back, **young-adult Canadian (Toronto-area) masculine**
  voice, unhurried and conversational like a friend talking rather
  than a polished assistant or news-anchor, lightly playful with a
  small dry smile in the voice, no British / Australian accent, no
  theatrical energy, no celebrity imitation — defined in
  `voice/profile.ts`, persona id `labz.chill-toronto.v1`). On the
  ElevenLabs path (default) the profile's `stylePrompt` is *not*
  consumed — ElevenLabs has no `instructions` surface; tone is
  shaped through voice id (`nPczCjzI2devNBz1zQrb` "Brian", a smooth
  casual NA male read) and `voice_settings` (stability 0.4,
  similarity_boost 0.75, style 0.6, speaker_boost true), all
  overridable via the `ELEVENLABS_*` env block. On the OpenAI
  fallback path the `stylePrompt` *is* forwarded verbatim as the
  `instructions` field on `gpt-4o-mini-tts` with voice `ballad`
  (warmer, storyteller-style read), which is how the laid-back
  young-adult delivery lands when the resolver picks OpenAI. Web
  Speech (the deeper fallback) has no equivalent surface — it
  ignores the prompt and reads news-anchor by design; that's a
  documented degradation, not a regression. The matching *written* tone lives on the backend in
  `apps/backend/src/services/persona.ts` and is injected into the
  chat system prompt so the lines Labz writes (then speaks) carry
  the same casual / banter posture and the same hard guardrails
  against slurs, mean put-downs, and protected-attribute teasing.
- Prepare text for speech without semantic change (`voice/prepare.ts`):
  strip markdown, unwrap links, replace bare URLs, truncate within
  the profile's max utterance length.
- Route the prepared utterance to the active `VoiceAdapter`.
- Gate spoken input with `voice/check.ts`: capture a short microphone
  sample, derive acoustic features locally, call `/api/voice/verify`,
  and block the transcript unless the backend passes the similarity
  check.
- Run passive listening (`voice/passive.ts` + `LabzHeader`) while the
  command center is visible. Background speech is dropped locally
  unless it starts with a Labz / AI Labeeb wake phrase and the remaining
  text looks like a command or question.
- Validate startup voice by synthesizing and playing a short utterance
  through the active adapter before the main experience mounts.
- Distinguish voice-ready, permission-needed, audio-blocked,
  provider-failure, playback-failure, no-adapter, and unknown-failure
  states during startup.
- Fall back to the next adapter when a provider-specific failure
  occurs, but never silently enter the main experience when no adapter
  can actually play speech.

Renderers and the header `speak()` short utterances after meaningful
state changes — never narration:

| Event                                        | Utterance              |
|----------------------------------------------|------------------------|
| `GmailMessageRenderer` draft prepared        | "Draft created."       |
| `GmailMessageRenderer` send succeeded        | "Email sent."          |
| `GmailMessageRenderer` send failed           | "That failed."         |
| `JobRenderer` apply succeeded                | "Application started." |
| `JobRenderer` apply failed                   | "That failed."         |
| `LabzHeader` chat reply (when TTS supported)  | the response, prepared |

`ServerTtsAdapter` (ADR-0020 → ADR-0029, the default) `POST`s the
prepared utterance and `styleDirectionFor(profile)` to
`/api/voice/speak`. The backend resolver forwards to **ElevenLabs**
(`eleven_multilingual_v2`, voice "Brian", default) or **OpenAI**
(`gpt-4o-mini-tts`, voice `ballad`, fallback) — both are
public-catalog voices; no cloned voices, no celebrity imitation. The
backend returns binary audio (`audio/mpeg` by default); the adapter
plays it via a single managed `HTMLAudioElement`. Each provider's API
key is read only in the backend; the browser never sees either. Every
call is risk-classed `labz.voice.speak` (low / reversible) and audited
with `target` reflecting the provider actually called; the audit
detail stores metadata only — never the input text and never the
audio.

Spoken input has two local gates (ADR-0032 + ADR-0033). `LabzHeader`
starts passive continuous recognition while the command center is
mounted and visible, and it starts a one-shot recognition pass when
the mic is clicked. Passive transcripts are filtered locally by
`passiveVoiceCandidate()` before any backend call: non-addressed room
conversation, incidental speech, and wake-word fragments are dropped.
Candidate transcripts then run `verifyVoiceBeforeCommand()`. The
browser derives a minimized feature vector locally; raw microphone
audio never leaves the browser. The backend route `/api/voice/verify`
scores the features against Labz's active voice profile, audits score /
threshold / reason / rounded feature metadata, and returns a pass/fail
verdict. If it fails, the transcript is not sent to command parsing or
`/api/chat`; Labz responds only with `Sorry, I only talk to Labeeb`.

If the server adapter is unreachable (no backend / 503 / network
down), the Voice Agent falls back to `WebSpeechAdapter`, which
narrows available voices to the profile's preferred locales
(en-CA → en-US → other non-UK / non-AU English), then walks
`webSpeechVoiceHints` in order — currently front-loaded with the
conversational young-adult-sounding Microsoft Natural / Online voices
(Andrew, Brandon, Liam, Eric), then mid-formality (Christopher,
Davis, Jason), then macOS classics. UK / AU voices (`Daniel`,
`Oliver`, `Arthur`, `Tony`, `Ryan`, `James`) are excluded by both the
hint list and the locale filter, which fixed the regression where
Labz read as a British man. The profile's abstract delivery params
(`pitch`, `rate`, `volume`) map to the Web Speech utterance.

The public API (`speak`, `voiceAvailable`, `cancelSpeech`,
`getVoiceAgent`, `validateStartupVoice`) is intentionally narrow —
adapter swaps are internal. Runtime acknowledgements after startup
still never throw into chat or renderer action paths, but startup is
different: Labz blocks at `StartupVoiceGate` until voice is validated
or a recovery action is shown.

Local development permission policy lives in
[`apps/frontend/src/lib/localPermissions.ts`](../../apps/frontend/src/lib/localPermissions.ts).
When the browser origin is `localhost`, `*.localhost`, or loopback
(`127.0.0.0/8`, `::1`), Labz initializes app-level voice permissions
as granted so refreshing the Vite app does not re-enter a muted or
permission-pending state. This is an app-level development policy
only: browser / OS restrictions still win, and production / deployed
origins keep the normal permission-aware posture. Voice startup logs
separate app permission state, provider failures, audio-engine
initialization, browser blocking, and autoplay/user-gesture failures.
If autoplay blocks startup playback, `ServerTtsAdapter` keeps the
already-fetched audio and `StartupVoiceGate` shows "Enable Labz voice"
so the click can retry playback immediately from a user gesture. The
command center mounts only after that retry succeeds. The header's
compact sound action remains as a post-startup recovery affordance for
route transitions or later browser playback interruptions.

Manual localhost validation for voice startup:

1. Fresh page load at `http://localhost:5173`: Labz must either speak
   the startup validation utterance and enter the command center, or
   stop on the voice recovery UI.
2. Hard refresh: the same gate must run again; no silent command-center
   entry is allowed.
3. Refresh after prior browser permission / user activation: Labz may
   pass the gate automatically only after playback succeeds.
4. Refresh after browser denial or permissions-policy block: Labz must
   show the permission / recovery state and keep the command center
   blocked.
5. Autoplay-blocked state: Labz must show "Enable Labz voice"; clicking
   it must retry the already-fetched startup audio and then continue
   only after playback succeeds.
6. Route transition or focus-panel change after startup: voice remains
   on the validated adapter and short acknowledgements still speak.
7. Provider or playback failure: Labz either falls back to another
   validated adapter or keeps startup in the recovery UI with a retry.

## 4. The Focus Panel

The Focus Panel (`apps/frontend/src/components/focus/FocusPanel.tsx`)
is the content surface beneath the Labz header. It is **generic** — it
knows nothing about Gmail, Calendar, Drive, Jobs, Banking, or any
other module.

### State

The active selection lives in a single React context
(`useFocus()` in `apps/frontend/src/components/focus/context.tsx`):

```ts
type FocusSelection =
  | { kind: "gmail-message";    id: string }
  | { kind: "gmail-compose";    id: "new"; initial?: { to, subject, body } }
  | { kind: "calendar-event";   id: string }
  | { kind: "calendar-upcoming"; id: string; payload: { events, limit, fetchedAt } }
  | { kind: "drive-file";       id: string }
  | { kind: "job";              id: string; payload?: CanonicalJob }
  | { kind: "jobs-history";     id: string }
  | { kind: "bank-account";     id: string; payload?: BankAccount }
  | { kind: "approval";         id: string; payload?: ApprovalRequest }
  | { kind: "memory-search";    id: string; payload: { query, scope, hits } }
  | { kind: "profile";          id: string };
```

The `gmail-compose`, `calendar-upcoming`, and `memory-search` kinds
are **chat-router-dispatched** (`apps/backend/src/services/chat-router/`).
A two-pass chat router classifies the user's free-text prompt, runs
the matching deterministic handler server-side (identity is resolved
in `gmail-compose`; calendar / memory data is gathered), and returns
a `FocusCard` on the chat response. `LabzHeader.focusCardToSelection`
maps that card onto a `FocusSelection`. Send (Gmail) still routes
through the ADR-0006 fresh-per-call approval card; the chat router
only previews.

The `profile` kind is the one well-known singleton — the id is fixed
(`labeeb`) and the renderer reads identity / linked accounts / source
readiness from `/api/status` + `/api/google/status`. Sensitive
attributes (age, gender, DOB, …) are intentionally **not** part of
the local profile and are not displayed — root `CLAUDE.md` §6 forbids
inventing them.

`FocusState = FocusSelection | null`. `null` is the idle state and
renders a calm, decorative LabzPresence orb (no helper copy) inside
the panel body. Fresh page/app instances always start at `null`,
regardless of any stale URL hash from a previous run; the hash is
only an in-session navigation aid after the command center mounts.
Clearing focus (Escape, or a `clear` command) brings the panel back
to idle — but Labz never leaves the screen because the header above is
the permanent home for the agent.

The visible chat log in the idle panel is also current-live-session
state. It is intentionally not restored from `conversation_messages`
on refresh. The backend persists conversation rows for memory,
summaries, auditability, and explicit history surfaces, but the main
widget sends the first chat after a refresh without a previously
latched `sessionId`, so Labeeb sees a clean Labz instance.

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

No edits to `FocusPanel.tsx`, `LabzHeader.tsx`, or `App.tsx` are
required.

## 5. Rail modules

A rail module is a compact, glanceable panel that lives in either the
left or right rail. Today's modules:

| Module     | File                                                          | Rail   | Click dispatches                |
|------------|---------------------------------------------------------------|--------|---------------------------------|
| Identity   | `components/home/LabzHome.tsx` (`IdentityEntry`)               | Top bar | `profile`                      |
| Google     | `components/GoogleWorkspace.tsx` (`GoogleRails`)              | Left   | `gmail-message` / `calendar-event` / `drive-file` |
| Jobs       | `components/modules/JobsModule.tsx`                           | Right  | `job` (rail click opens detail; inline Apply button **also** focuses the job and runs the apply workflow inside the Focus Panel) |
| Finance    | `components/modules/FinanceModule.tsx`                        | Left   | `bank-account`                  |
| Phone      | `components/modules/PhoneModule.tsx`                          | Right  | phone presence/status           |
| Social     | `components/modules/SocialModule.tsx`                         | Right  | social presence/status          |

### Identity entry

The left-rail identity surface is **not** a multi-row card. It is a
single compact pill (`IdentityEntry`) showing Labeeb's display name
that opens the full profile in the Focus Panel via `kind: "profile"`.
The earlier `IdentityStrip` (email + Google address as rail rows) was
constitutional clutter — detail belongs in the Focus Panel.

### Google rail sizing hierarchy

The left rail's three Google panels are sized by relative `flex-grow`,
not absolute heights, so the page never scrolls and the hierarchy
holds at any viewport:

| Panel    | `flex-grow` | min height | max height |
|----------|-------------|------------|------------|
| Inbox    | 5           | 260px      | (unbounded inside rail) |
| Calendar | 3           | 200px      | 320px |
| Drive    | 2           | 160px      | 280px |

Drive is the smallest because its content is the least time-sensitive
and its rows are deliberately compact: a 36-pixel thumbnail (for
images) or a coloured type chip (PDF / DOC / XLS / …) + filename +
relative date, all in a single row. Calendar shows event title + the
"Event" / "All day" tag, then a single meta line (start time + range
+ optional location). Inbox keeps its three-line snippet layout
because previewable subject lines are what triage relies on.

The Inbox panel header carries an **All / Unread** tab control
inline with the title. The active tab drives the `unread` query on
`GET /api/google/gmail/recent` (`unread=1` swaps the upstream Gmail
`q` from `in:inbox` to `in:inbox is:unread`) — never client-side
filtering. Switching tabs refetches the rail but leaves the Focus
Panel's selection untouched. When Labz successfully sends a reply,
the backend strips the UNREAD label from the original message and
the rail re-fetches via the shared `InboxRefreshProvider` so the
just-replied-to message disappears from the Unread view without an
app restart. The mark-as-read side effect is best-effort: a failure
there is audited as `google.gmail.message.mark-read` outcome
`failure` and surfaced in `GmailSendResponse.reason`, but it never
reverses the send.

The rail **defaults to the Unread tab** so Labeeb lands on what
actually needs attention. The first Unread fetch decides whether
that default sticks: if it returns zero items we silently flip to
All, exactly once per mount, so a quiet inbox never opens onto an
empty pane. After that first decision the user's manual tab
selection is sticky for the rest of the session.

The **Unread tab carries a small numeric badge** populated by a
separate count-only fetch (`?unread=1&limit=10`) that runs on every
inbox refresh, so the count stays visible while the All tab is
active. Counts saturate at the backend's per-call cap (10) render
as `10+`; zero unread hides the badge entirely.

The tab control implements the WAI-ARIA **roving-tabindex** pattern:
only the active tab is in the tab order (`tabIndex=0`), the others
are reachable with `ArrowLeft` / `ArrowRight` (wrap-around) and
`Home` / `End`. Selection activates on the same key press —
appropriate for two cheap inbox filters where a separate "activate"
step would only add friction.

### Jobs rail card

Each Jobs rail card is a `div[role=button]` (not a `<button>`) so the
inline Apply and Dismiss buttons can nest inside without violating
HTML. The card click toggles the Focus Panel. The inline Apply button
calls `event.stopPropagation()` and routes through the shared
`useApplyToJob` hook
([`apps/frontend/src/lib/jobs/applyToJob.ts`](../../apps/frontend/src/lib/jobs/applyToJob.ts)),
which (a) sets focus to the job so the Focus Panel mounts
`JobRenderer` and the center widget becomes the live application
workspace, and (b) drives `POST /api/jobs/canonical/:id/apply`. The
shared hook is the **only** frontend path into the apply endpoint —
`JobRenderer`'s in-panel Apply button calls it too (with
`openCenterWidget: false`, since the job is already focused) so both
surfaces share one workflow, one idempotency key, and one error
channel. The inline **×** button (`jobs-rail-dismiss`) stops
propagation and opens an inline `DismissPopover` (ADR-0014). The popover collects an optional 280-char
reason and an "Also future jobs from <Company>" checkbox; on confirm
it drives `POST /api/jobs/canonical/:id/dismiss` and, if the checkbox
is on, `POST /api/jobs/standing-rules` for that employer. Esc and
click-outside cancel without dismissing. The card body shows title,
company, location, and salary (when the provider supplied one).
Persistent applied-job dedup is unchanged — the backend's
`UNIQUE(canonical_job_id)` constraint is the source of truth, and the
rail mirrors but never overrides it.

The compact rail shows **only actionable new jobs**: applied,
in-flight, failed, needs-review, and dismissed canonical rows never
appear inline (ADR-0013). Each rail card carries Apply and × side by
side, plus the title / company / location / salary block. Clicking the
rail header (`rail-module-head-button`) opens the persistent Jobs
history view in the Focus Panel via `setFocus({ kind: "jobs-history" })`
— see [ADR-0013](../adr/0013-job-dismissal-and-history.md).

### Jobs history (Focus Panel)

`JobsHistoryRenderer` is the persistent state surface for the Jobs
module. It groups records into six sections — Applied, In progress,
Needs attention, Failed, Not interested, and **Standing rules**
(ADR-0014). Each dismissed row offers **Undo** plus **Block all**
(creates a standing rule for that employer; switches to "Blocked"
once an active rule already covers it). The Standing rules section
lists each active rule with a **Remove** button that deletes it via
`DELETE /api/jobs/standing-rules/:id`. The server's
`JobRestoreResponse.reappearsInFeed` flag is surfaced verbatim so the
operator sees whether the restore will actually return the row to the
active list. The compact rail never duplicates this content; the rail
is for new actionable rows only.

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

Rails are unordered lists conceptually. If either rail starts to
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
- **Reintroducing "Back to Labz" navigation.** Labz is persistent at
  the top of the workspace; opened content renders beneath the
  header. A "go back to the Labz page" affordance is a category
  error.
- **Onboarding microcopy on the home page.** Labz is personal
  software for Labeeb; the interface assumes he knows what each
  surface is. "Speak to Labz", "Ask Labz anything", and similar
  helper text do not belong here.
- **Verbose voice narration.** Voice utterances are short
  acknowledgements after meaningful state changes — never
  step-by-step commentary.

A change that turns the home screen into a vertical feed, introduces
a parallel "details panel" outside the Focus Panel, restores a
"Back to Labz" pattern, or adds onboarding microcopy must be rejected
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
