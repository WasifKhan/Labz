# Architectural Decision Records (ADRs)

An ADR is a short, durable record of a decision Waz has made: what
was decided, why, and what the alternatives were. ADRs are the only
place "we should consider X" becomes "we are doing X".

## How to add one

1. Copy [`template.md`](./template.md) to `NNNN-short-title.md`
   where `NNNN` is the next zero-padded id.
2. Fill in every section.
3. Set `Status: Proposed`.
4. When accepted, change to `Status: Accepted` and link from any
   doc whose content depends on the decision.
5. If superseded later, change to `Status: Superseded by ADR-XXXX`
   and leave the file in place. ADRs are append-mostly; we
   preserve history.

## Index

- [`0001-decisions-deferred.md`](./0001-decisions-deferred.md) —
  Records the intentional non-decisions at repository
  initialization.
