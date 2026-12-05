"""WP-AC3a — levels are tags, not a ladder (Q-3). THE level predicate.

docs/WP-AC3_LevelsAsTags_Kickoff.md §3, §4 steps 2-4.

A person (or an agent run) holds a SET of levels. Holding Protected B no
longer implies Protected A. The lowest level is held implicitly by everyone,
exactly as today's floor. Rank stays, but only for display order, the upload
default and the downgrade rule (Q-25): never for "may this be seen".

Every access decision about a level goes through a `Levels` object:

    levels.holds_rank(r) / holds_code(c)   — may a thing at this level be seen
    levels.codes / levels.ranks            — for SQL `= ANY(:ranks)`
    levels.top                             — the most sensitive held level
                                             (display, the upload default)

The checkpoint (`checkpoint_wp_ac3.sh`, pin) greps the backend for an
access-deciding rank comparison outside this module and an allowlist of
display-only sites.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

from fastapi import HTTPException
from sqlalchemy import text


@dataclass(frozen=True)
class Levels:
    """A held set of levels. `rows` are classification rows
    {id, code, rank, display_label, collection_name, legacy_collections},
    rank-ordered; the lowest level is always among them."""
    rows: tuple = field(default_factory=tuple)

    @property
    def codes(self) -> frozenset[str]:
        return frozenset(r["code"] for r in self.rows)

    @property
    def ranks(self) -> list[int]:
        return sorted(int(r["rank"]) for r in self.rows)

    @property
    def ids(self) -> list[str]:
        return [str(r["id"]) for r in self.rows]

    @property
    def top(self) -> dict:
        """The most sensitive held level: {rank, code, display_label}."""
        t = max(self.rows, key=lambda r: int(r["rank"]))
        return {"rank": int(t["rank"]), "code": t["code"],
                "display_label": t["display_label"]}

    def holds_rank(self, rank) -> bool:
        return rank is not None and int(rank) in set(self.ranks)

    def holds_code(self, code) -> bool:
        return code in self.codes

    def holds_all_ids(self, ids) -> bool:
        mine = set(self.ids)
        return all(str(i) in mine for i in ids)

    def intersect(self, other: "Levels") -> "Levels":
        keep = other.codes
        return Levels(tuple(r for r in self.rows if r["code"] in keep))

    def public(self) -> list[dict]:
        """The held set for an API response, rank-ordered."""
        return [{"code": r["code"], "rank": int(r["rank"]),
                 "display_label": r["display_label"]}
                for r in sorted(self.rows, key=lambda r: int(r["rank"]))]

    def to_json(self) -> str:
        return json.dumps([{k: (str(v) if k == "id" else v) for k, v in r.items()}
                           for r in self.rows])

    @classmethod
    def from_json(cls, raw: str) -> "Levels":
        return cls(tuple(json.loads(raw)))


_LEVEL_COLS = ("id, code, rank, display_label, collection_name, legacy_collections")


async def ladder(conn) -> list[dict]:
    rows = (
        await conn.execute(text(f"SELECT {_LEVEL_COLS} FROM classifications ORDER BY rank"))
    ).mappings().all()
    return [{**dict(r), "id": str(r["id"]),
             "legacy_collections": list(r["legacy_collections"] or [])} for r in rows]


def _with_floor(all_levels: list[dict], held_ids: set[str]) -> Levels:
    """The held rows plus the lowest level (everyone's implicit floor)."""
    if not all_levels:
        return Levels(())
    floor_id = all_levels[0]["id"]
    want = held_ids | {floor_id}
    return Levels(tuple(r for r in all_levels if r["id"] in want))


async def levels_for_user(conn, user_id) -> Levels:
    """Lv(u) = lowest level ∪ every level any of the user's groups holds."""
    all_levels = await ladder(conn)
    held = (
        await conn.execute(
            text("SELECT DISTINCT gl.classification_id FROM group_levels gl "
                 "JOIN group_members gm ON gm.group_id = gl.group_id "
                 "WHERE gm.user_id = :uid"),
            {"uid": str(user_id)},
        )
    ).scalars().all()
    return _with_floor(all_levels, {str(h) for h in held})


async def levels_for_agent(conn, agent_id) -> Levels:
    all_levels = await ladder(conn)
    held = (
        await conn.execute(
            text("SELECT classification_id FROM agent_levels WHERE agent_id = :a"),
            {"a": str(agent_id)},
        )
    ).scalars().all()
    return _with_floor(all_levels, {str(h) for h in held})


async def levels_from_ids(conn, ids) -> Levels:
    all_levels = await ladder(conn)
    return _with_floor(all_levels, {str(i) for i in (ids or [])})


def ladder_up_to(all_levels: list[dict], code: str) -> list[dict]:
    """AC3a's single "highest level" picker (role screen, agent editor)
    means every level at or below it — the migration's backfill rule, so
    behaviour is identical (T-20). Display ordering, not an access check."""
    chosen = next((r for r in all_levels if r["code"] == code), None)
    if chosen is None:
        return []
    return [r for r in all_levels if int(r["rank"]) <= int(chosen["rank"])]


# ── The upload / assignment rule (Q-25) ───────────────────────────────────────

def default_level(levels: Levels) -> str:
    """The upload default: the most sensitive held level."""
    return levels.top["code"]


def needs_downgrade(levels: Levels, chosen: dict) -> bool:
    """A held level that is not the most sensitive held one needs
    classification.downgrade (Q-25). Ordering only."""
    return int(chosen["rank"]) < levels.top["rank"]


def refusal_for(levels: Levels, chosen: dict, perms: set[str] | None,
                *, downgrade_rule: bool = True) -> str | None:
    """None if `chosen` may be assigned; else the refusal reason. The
    wording is today's (tests and the UI key on it): a level you do not
    hold is "classification above clearance"."""
    if not levels.holds_code(chosen["code"]):
        return "classification above clearance"
    if downgrade_rule and needs_downgrade(levels, chosen) and \
            "classification.downgrade" not in (perms or set()):
        return "down-classification not permitted"
    return None


def raise_if_refused(reason: str | None, status_map: dict | None = None) -> None:
    if reason is not None:
        raise HTTPException(status_code=(status_map or {}).get(reason, 403), detail=reason)
