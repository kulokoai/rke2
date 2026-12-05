# Generated Dashboard PDF Export Gap

## Status

Not implemented. The Node-RED dashboard JSON pipeline (`output_format: "dashboard"`) is live, but `POST /api/dashboard/:id/pdf` is not yet served by the backend. The Next.js BFF route at `ui/src/app/api/dashboard/[id]/pdf/route.ts` proxies straight to Node-RED, which today returns a non-200 response. The UI surfaces the backend error message, so the rest of the dashboard experience continues to work.

## Required Contract

When implemented, the endpoint must accept:

- Method: `POST`
- Path: `/api/dashboard/:id/pdf`
- Content-Type: `application/json`
- Body: `{ "dashboard": <DashboardPayload> }` (the same canonical JSON the UI received from `/query`)

And return:

- Content-Type: `application/pdf`
- Content-Disposition: `attachment; filename="<id>.pdf"`
- Status: 200

## Owner

Backend (Node-RED appliance image) until/unless we adopt the BFF-side option below.

## Implementation Options

| Option | Where it runs | Pros | Cons |
|---|---|---|---|
| Node-RED + headless renderer (e.g. `wkhtmltopdf` exec, `weasyprint`, or a Python helper) | Appliance | Keeps the contract path as written; matches existing Node-RED service pattern. | Adds a new runtime dependency to the appliance image. Must handle binary streaming. Charts will require either pre-rendered SVG or an HTML+JS rendering harness. |
| BFF (`@react-pdf/renderer` or `puppeteer-core`) | Next.js app | Dashboard payload already lives in browser sessionStorage and the BFF can re-render the same React widgets. No new appliance dependencies. | Adds a heavy dependency to the BFF and (for puppeteer) a Chromium binary. Requires aligning chart rendering with the UI components. |
| Defer permanently | n/a | Zero work. | UI export action stays broken. |

## Fallback Behavior Today

- The BFF route returns the upstream Node-RED status to the UI.
- The UI shows the backend error message inline.
- No telemetry side effects; PDF export is best-effort.

## Recommended Next Step

Pick the BFF-side option if the dashboard JSON is the canonical source of truth (it currently is, since dashboards live only in browser sessionStorage). If a future change persists dashboards in SQLite/Prisma, the Node-RED option becomes more attractive because the appliance can render without a live browser session.
