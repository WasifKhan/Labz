# ADR-0028 — Prioritized Google memory indexing

- **Status:** Accepted
- **Date:** 2026-05-16
- **Owner:** product-architect

## Context

ADR-0021 originally limited Google-backed memory ingestion to recent
Gmail plus three configured Drive folders: truth-objective,
truth-subjective, and diary. Labeeb first widened this to full Drive
corpus indexing, then narrowed the Drive side into a hardcoded
priority list so Labz deeply understands the highest-signal personal
documents without spending startup time and local storage on every
readable Drive file.

This is an explicit authorization to read full Gmail message bodies
and the prioritized readable Drive files below through the existing
Labeeb-pinned Google OAuth grant. It does not authorize any Google
write, delete, send, share, ACL, or account-setting action.

## Decision

Labz indexes Gmail broadly and Drive selectively for local memory:

1. Gmail memory sync paginates through all visible Gmail messages,
   including Spam and Trash, and fetches full message detail for
   each message. No application cap is applied.
2. Drive memory sync lists non-trashed Drive entries with parent ids,
   resolves paths locally, and indexes only the hardcoded priority
   set below. Every other Drive folder/file is ignored by memory sync.
3. Highest-priority sources are digested most thoroughly:
   - Diary
   - Belief System
   - Long Term

   A matching document name OR any file inside a folder with one of
   those names is indexed as full-text chunks with salience `100`.
   When the LLM provider is configured, Labz also writes a dense
   durable digest record for each such source so nuanced facts,
   beliefs, long-horizon goals, relationships, tensions, timelines,
   and cross-references remain available across restarts.
4. Secondary Drive priorities are indexed as full-text chunks for
   semantic retrieval, in this order:
   - `grand vision / company details` folder descendants.
   - `our PhD / Masters / Published papers` folder descendants
     (also accepts `PhD / Masters / Published papers`).
   - `Comedy` folder descendants.
   - `extra / memories` folder descendants.
   - Direct files in `Professional Life`; subfolders are ignored.
   - Direct files in `truth-objective`; subfolders are ignored.
5. Long Gmail and selected Drive text is split into bounded local
   `memory_records` chunks so retrieval can surface exact relevant
   lines later without injecting the whole corpus into every chat
   prompt.
6. Unsupported selected binary files are recorded in `memory_sources`
   as metadata-only entries. They are not OCR'd or parsed unless a
   future ADR authorizes a parser for that file class. Gmail
   attachments are likewise not downloaded by memory sync.
7. All ingestion remains read-only, source-attributed, revocable via
   memory deletion, and audit-logged with metadata only. Audit entries
   never store raw email bodies or Drive file contents.
8. Chat remains retrieval-based: it uses indexed records relevant to
   the prompt. It must not paste the full indexed Google memory into every
   model call.

## Consequences

- Labz can answer questions like "Who is Mia?" when the answer appears
  in indexed Gmail or the prioritized Drive files.
- Initial Drive sync is bounded by the priority set rather than the
  entire Drive account. Change detection skips unchanged
  messages/files on later passes.
- The local SQLite store may grow substantially because Gmail/Drive
  content is chunked into memory records.
- This ADR supersedes the ADR-0021 implementation detail that Gmail
  sync reads only recent messages and Drive sync reads configured
  truth/diary folder ids. Drive priority is now name/path-based and
  hardcoded unless a later ADR changes it.

## Safety boundaries

- No outbound action is authorized.
- No Google mutation is authorized.
- No credential capture or new scope is authorized.
- The Google account pin from ADR-0007 remains mandatory.
- The Labeeb-first transparency principle from ADR-0021 still applies:
  this context is available to Labeeb in his own dashboard, while
  outbound sharing remains governed by root `CLAUDE.md` §5 and §12.
