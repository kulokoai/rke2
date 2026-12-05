# PostgreSQL hot ingestion store

## Scope

`Document` and `IngestionAttempt` use a dedicated PostgreSQL database
(`rag_documents`, login `rag_documents`). The remaining rag-ui data stays in
SQLite:

- users, auth, preferences
- conversations and messages
- prompts and developer keys
- audit, query, session, ingestion, and token telemetry
- ingestion-source configuration and checks

## Runtime routing

`ui/src/lib/prisma.ts` exposes the existing `prisma` API but routes the
`document` and `ingestionAttempt` delegates to the generated
`@prisma/hot-client` when `HOT_DATABASE_URL` is set. Other delegates continue
to use `@prisma/client` and `DATABASE_URL=file:/data/db.sqlite`.

Transactions containing Document/attempt operations must use
`hotPrisma.$transaction`. Transactions for prompts and other SQLite models
continue to use `prisma.$transaction`.

There are deliberately no PostgreSQL foreign keys from:

- `Document.uploadedById` to the SQLite `User` table
- `Document.ingestionSourceId` to the SQLite `IngestionSource` table

Those fields retain IDs for filtering and attribution. Application code owns
referential cleanup across the database boundary.

## Deployment and cutover

`auto/deploy.sh`:

1. Deploys PostgreSQL.
2. Creates `rag-ui-hot-db` once (random password; never rewritten).
3. Ensures role/database `rag_documents` exist.
4. Starts rag-ui with both `DATABASE_URL` and `HOT_DATABASE_URL`.
5. Applies SQLite and PostgreSQL migrations.
6. Runs `prisma-hot/migrate-from-sqlite.cjs` once, then writes marker
   `document-sqlite-v1`.
7. Verifies PostgreSQL contains at least all legacy Document/attempt rows.

The cutover copy is insert-only and marker-gated. After the marker exists,
restarts never re-copy stale SQLite rows.

The old SQLite tables remain as a migration source and rollback snapshot, but
application reads and writes are routed to PostgreSQL after deployment.

## Verification

```bash
kubectl -n rag exec deploy/rag-ui -- node -e '
const {PrismaClient}=require("@prisma/hot-client");
const p=new PrismaClient();
Promise.all([p.document.count(),p.ingestionAttempt.count()])
  .then(([documents,attempts])=>console.log({documents,attempts}))
  .finally(()=>p.$disconnect());
'
```

During bulk ingest, callback state-machine transactions execute in PostgreSQL,
so SQLite contention no longer blocks Document/attempt updates.

## Vector reset

`bin/resetvector.sh` flushes Qdrant and must clear **both** stores:

1. PostgreSQL `rag_documents`: `TRUNCATE "IngestionAttempt", "Document"` (live metadata)
2. SQLite: legacy `Document`/`IngestionAttempt` plus ingestion events, source checks, and ingestion token telemetry

Leaving either store uncleared causes upload dedup to skip re-imports.
