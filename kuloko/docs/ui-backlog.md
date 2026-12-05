# UI backlog — items surfaced in hands-on testing

Small, non-architectural UI work queued for a natural WP slot (most likely
alongside WP1a-5's admin work or a dedicated polish slice). Recorded here so
they aren't lost; neither blocks a current exit test.

## UB-1 — Show full names, not surnames, wherever identity/clearance appears (raised 2026-07-08 — **DONE 2026-07-10**, first Phase 1b item)

**Shipped:** every identity render goes through `formatIdentity()`
(`ui/src/lib/identity.ts`) — "Full Name (username)" — on the Users screen
(rows AND destructive-action confirm dialogs), Groups member checklist,
Audit actor column (backend now supplies actor_display_name beside
actor_username), and the sidebar profile chip. Display-only: enforcement
untouched (acceptance Part 9 checks the APIs supply the fields; parts 2-8
re-prove enforcement). Note: /admin/users/[id] (UserDetailsDashboard) and
AdminUsersManager are unreachable next-auth/Prisma legacy — left as-is.

Original finding: during the WP1a-4b checkpoint two test users shared a surname and the
identity displays (Users screen rows, clearance badges, group member lists,
audit actor column, profile chip) were genuinely confusing and error-prone —
in a clearance context, mistaking WHOSE ceiling you are editing is a safety
issue, not a nicety. Display `display_name` (full name) everywhere identity
is shown, falling back to username; audit rows should render actor as
full name + username. Sweep: UsersScreen, GroupsScreen member list,
UserDetailsDashboard, AuditScreen, AppSidebar profile chip.

## UB-3 — Complete, searchable document register (raised 2026-07-10 — **DONE 2026-07-10**, both halves)

**Shipped (second half):** GET /api/documents (source.view) builds one
row per document from durable state — document_classifications +
ingest_files + per-source Qdrant counts across the CALLER's allowed
collections — with q= name search and classification= filter, server-side
clearance filtering (absence == nonexistence: the list-form no-oracle),
and split pages rolled up to their parent. The Documents screen renders
it with search box + classification select + per-row Download/Purge.
Acceptance Part 10 covers the original gap (visible in the register after
scrolling out of the event feed), search/filter subsets, clearance
filtering + no oracle, 403+audit without source.view, and purge-from-
register with a blast-radius canary.

Original finding: the Documents screen showed only "recent pipeline events" (last 50
ingestion_events) — an operator cannot FIND older documents through the
UI, which makes the WP1a-5 purge button only partially usable: anything
that scrolled out of the event feed is invisible, and the 2026-07-10
corpus reset had to be driven through the API against a psql/Qdrant
enumeration. Needed: a real document register — one row per document
(not per event) with name, classification, chunk/vector count, ingest
status, dates — searchable/filterable, with download + purge actions per
row. Natural backend: document_classifications joined to ingest_files
and per-source Qdrant counts (a `GET /api/documents` list endpoint behind
source.view; classification-filtered display is convenience, clearance
enforcement stays on the download/purge routes). Natural WP slot: this is
the "classification-aware view of ingested documents" half of Decision 5
that WP1a-5 delivered only minimally — schedule at the 1a boundary or as
the first polish slice in 1b.

**Expansion (2026-07-10, from corpus-reset use): destructive actions must
be per-document, never per-event.** The original screen rendered one row
per pipeline STAGE, each with its own Purge button — a single document
appeared as several purgeable rows, and purging the second row of the
same document produced a confusing "document not found" (the first purge
had already succeeded). Safety-relevant for a delete feature: the row an
operator acts on must represent the thing being deleted.
**FIXED (minimal subset) same day:** the screen now derives one row per
document (latest stage, chunk count, last activity) owning the single
Download + Purge actions, and the raw event stream below is progress-only
with no buttons. STILL OPEN for the full item: the document rows are
derived from the recent-events window, not a complete register — the
searchable one-row-per-document list from the DB tables above remains the
backlog work.

## UB-2 — Mid-conversation model switching: guard or warn (raised 2026-07-08, two-model checkpoint)

Switching the picker mid-conversation produced confusing results during
testing. Root cause of the worst confusion (per-model context sizing +
history not reaching generation) is FIXED — history now genuinely follows
the conversation across a switch, budget-charged per model. Remaining UX
question once retested on the fixed stack: answers can still legitimately
change tone/quality across a mid-thread switch. Options, in preference
order per current thinking:
1. Inline notice bubble in the thread at the switch point
   ("Model changed: Qwen 2.5 14B → Mistral 7B") — cheap, honest, keeps the
   feature.
2. Confirm dialog on switching with a non-empty thread.
3. Lock the picker per conversation (new chat to change models) — safest,
   least flexible.
Decide AFTER re-testing conversations on the model-aware context fix;
if confusion persists, prefer (1) + message metadata already records the
answering model per turn.

## UB-5 — "Source not tracked" label in the citation drawer is misleading (raised 2026-07-18)

Surfaced during the Phase A citation-chip investigation: the source drawer
prints "Source not tracked" when a citation carries no `documentId` — but
that refers to the LEGACY UI tracking DB (SQLite), not the control-plane
register. A document ingested via the pending-drop path (e.g. the expired
harness fixture) shows as tracked/indexed in the Data Ingestion register
while its citation says "not tracked" — two meanings of "tracked" on
adjacent screens, and it sent the hand-testing debugging toward an
identity-resolution theory when the real issue was CSS clipping. Fix when
touched next: reword (e.g. "No pipeline record" or drop the line), or
resolve against the register instead of the legacy tracking DB.
