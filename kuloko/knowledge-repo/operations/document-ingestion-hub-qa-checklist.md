# Document Ingestion Hub QA Checklist

## Upload Files

- Sign in as a regular user and confirm the Document Hub loads.
- Drag/drop one supported document and confirm it appears in the queue.
- Confirm successful uploads show queued/indexing status and failed uploads show the upstream error.
- Confirm upload activity appears in the Audit Trail tab.

## Source Configuration

- Sign in as an admin or superuser.
- Create a `local_folder` source with a path visible to the appliance/backend.
- Create a `mapped_location` source with a UNC or mounted network path.
- Confirm invalid interval schedules below five minutes are rejected.
- Sign in as a regular user and confirm source creation/actions are disabled.

## Backend Fallback

- With backend ingestion endpoints unavailable, run Test Access and Run Now.
- Confirm deterministic mock results are shown with backend-required messaging.
- Confirm the UI remains usable and source/check rows are still recorded.

## Audit Trail

- Confirm source create, test, run, disable, upload success, and upload failure events appear.
- Confirm source checks show discovered, indexed, skipped, and failed counts.
- Confirm timestamps, user labels, source labels, and status badges are legible.

## Deployment Readiness

- Run Prisma migrations before testing a fresh environment.
- Confirm `knowledge-repo/contracts/document-ingestion-backend-api.md` matches backend expectations before replacing mock fallback with real scanning.
- Confirm Docker runtime still includes `public/` assets when any downloadable ingestion templates are added in future updates.
