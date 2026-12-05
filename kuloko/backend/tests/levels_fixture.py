"""WP-AC3a test helper: a held SET of levels on the seeded four-level ladder.

`upto(r)` is what a pre-AC3 "clearance rank r" meant (every level at or
below r), so a test that used to pass a rank now passes the same access as a
set. `only(*codes)` is a non-nested set (tags, Q-3), plus the lowest level.
"""

from kuloko_api.levels import Levels

LADDER = [
    {"id": "00000000-0000-0000-0000-000000000000", "code": "UNCLASSIFIED", "rank": 0,
     "display_label": "Unclassified", "collection_name": "rag-unclassified",
     "legacy_collections": ["rag-docs"]},
    {"id": "00000000-0000-0000-0000-000000000001", "code": "PROTECTED_A", "rank": 1,
     "display_label": "Protected A", "collection_name": "rag-protected-a",
     "legacy_collections": []},
    {"id": "00000000-0000-0000-0000-000000000002", "code": "PROTECTED_B", "rank": 2,
     "display_label": "Protected B", "collection_name": "rag-protected-b",
     "legacy_collections": []},
    {"id": "00000000-0000-0000-0000-000000000003", "code": "PROTECTED_C", "rank": 3,
     "display_label": "Protected C", "collection_name": "rag-protected-c",
     "legacy_collections": []},
]


def upto(rank: int) -> Levels:
    return Levels(tuple(r for r in LADDER if r["rank"] <= rank))


def only(*codes: str) -> Levels:
    keep = set(codes) | {"UNCLASSIFIED"}
    return Levels(tuple(r for r in LADDER if r["code"] in keep))
