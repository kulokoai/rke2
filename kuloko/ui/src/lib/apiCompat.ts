/**
 * The desktop's half of the compatibility contract (RELEASING.md §2).
 *
 * The Windows app compiles this UI in and connects to whichever appliance its
 * installer named. A newer UI against an older appliance would call endpoints
 * that don't exist there, and its screens would fail one by one. Instead the
 * app reads `GET /api/version` once, before anything renders, and refuses
 * clearly when the appliance offers a lower API level than this UI needs.
 *
 * Bump REQUIRED_API_LEVEL in the same PR as a UI change that depends on a new
 * or changed endpoint, to the level kuloko-api raised to for it
 * (backend/kuloko_api/build_info.py). The browser build doesn't check: the
 * appliance serves that UI itself, so the two can't disagree.
 *
 * Level 4 (WP-AC2): every upload has its own identity. The upload screen
 * follows progress by the identity the upload returns, sends `replace` to
 * replace a chosen document, asks GET /api/prep/register-lookup for the
 * "already exists" choice, and shows `display_name` wherever a document is
 * named. An older appliance has none of that, so it is refused.
 *
 * Level 5 (WP-AC3a): levels are a held set, not a ladder. GET
 * /api/classifications returns `levels` + `default_code` instead of
 * `ceiling`, /api/auth/me, /api/users and /api/groups carry `levels`, and a
 * role's levels are written with PUT /api/groups/{id}/levels (the old
 * PUT .../ceiling is gone). An older appliance has none of that, so it is
 * refused.
 *
 * Level 6 (WP-AC4a): a document carries zero or more labels. Upload sends
 * repeated `labels` fields (the single `compartment` field is gone), the
 * register editor is GET/PUT /api/documents/{name}/labels, register rows,
 * chat sources and the classification frame carry `labels` lists, workflow
 * nodes carry `label_ids`, and Prep contract v3 sends `label_keys`.
 *
 * Level 7 (WP-AC5a/b): restricted cases. My cases, the case page, the
 * custodian screen, case types, "Restrict to…" (upload `case_handle`, Prep
 * contract v4 `case_handle` and bootstrap `member_cases`), the label-gap
 * warning and server notices in the bell all use /api/cases*, /api/case-types*,
 * /api/custodian/* and /api/notices. An older appliance has none of that.
 *
 * Level 8 (WP-AC6): case lifecycle. The case page's close / reopen / review /
 * deputy / confirm controls and the custodian's archive / reactivate / retire /
 * appoint-owner / emergency-access panel call endpoints a level-7 appliance
 * does not have.
 *
 * Level 9 (WP-AC5F-1): the organisation profile (/api/appliance/profile,
 * /public, /starter-packs): the first run, Admin → Organisation, and the
 * restricted-cases switch that hides the case screens.
 *
 * Level 10 (WP-OR1): originals stay home. Every result thumbnail is GET
 * /api/documents/{name}/preview (a video's still with ?at=), "Where is the
 * original?" is GET .../origin, the app reports .../original-opened, and
 * upload sends `location`/`location_kind`. A level-9 appliance has no
 * preview route, so every thumbnail would be blank.
 */
export const REQUIRED_API_LEVEL = 10;

export type ApplianceCompat =
  | { kind: "ok"; version: string; apiLevel: number }
  /** `version`/`apiLevel` are null when the appliance predates /api/version. */
  | { kind: "too-old"; version: string | null; apiLevel: number | null }
  /** Unreachable or answering oddly: don't block on what may be transient;
   *  the screens report the appliance's state as they always have. */
  | { kind: "unknown" };

export function judgeApplianceVersion(
  status: number,
  body: unknown,
  required: number = REQUIRED_API_LEVEL
): ApplianceCompat {
  // /api/version is the contract's own first endpoint: an appliance without
  // it is older than the contract, so older than anything this UI needs.
  if (status === 404) return { kind: "too-old", version: null, apiLevel: null };
  if (status !== 200 || typeof body !== "object" || body === null) return { kind: "unknown" };
  const { version, api_level: apiLevel } = body as { version?: unknown; api_level?: unknown };
  if (typeof version !== "string" || typeof apiLevel !== "number" || !Number.isInteger(apiLevel)) {
    return { kind: "unknown" };
  }
  return apiLevel < required
    ? { kind: "too-old", version, apiLevel }
    : { kind: "ok", version, apiLevel };
}
