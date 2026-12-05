"""UI-08 — which build of kuloko-api is running, for the About box.

`__version__` is a release number and moves rarely, so on its own it cannot
tell two deployments apart ("the version never changes"). The image build
writes build-stamp.json next to the package (see backend/Dockerfile): an id
(KULOKO_BUILD_ID when the deploy passes one, else a hash of the API source and
migrations) and the UTC time the image was built. Outside an image there is no
stamp, and the About box says "development build" rather than inventing one.
"""

import json
from functools import lru_cache
from pathlib import Path

# The API's contract level for clients (RELEASING.md §2): bump only when the
# UI depends on a new or changed endpoint. 2 = conversation archive/delete.
# 3 = GET /api/version, which the desktop checks on connect.
# 4 = WP-AC2: every upload gets its own identity; replace is explicit
#     (`replace` on upload and on the Prep token; register-lookup returns
#     {"matches": [...]}).
# 5 = WP-AC3a: levels are a held SET (`levels`, `default_code` replace
#     `ceiling`; PUT /groups/{id}/levels replaces PUT /ceiling).
# 6 = WP-AC4a: labels, many per document (`labels` lists replace the single
#     compartment; Prep contract v3 `assignable_labels` / `label_keys`).
# 7 = WP-AC5a: restricted cases (/api/cases, /api/case-types, /api/notices,
#     /api/custodian/cases; `case_handle` on upload; Prep contract v4
#     `member_cases` / `may_create_case` / token `case_handle`).
# 8 = WP-AC6: case lifecycle (close/reopen/recertify/deputy/confirm under
#     /api/cases/{handle}; archive/reactivate/retire/owner/emergency-member
#     and GET /api/custodian/cases/{handle}; `review_due`/`overdue`).
# 9 = WP-AC5F-1: /api/appliance/{public,profile,starter-packs}.
# 10 = WP-OR1: /api/documents/{name}/{preview,origin,original-opened}, upload
#     `location`/`location_kind`, policy documents.keep_originals.
API_LEVEL = 10

_STAMP = Path(__file__).resolve().parent.parent / "build-stamp.json"


@lru_cache(maxsize=1)
def build_stamp() -> dict:
    try:
        data = json.loads(_STAMP.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"id": None, "date": None}
    return {"id": data.get("id") or None, "date": data.get("date") or None}
