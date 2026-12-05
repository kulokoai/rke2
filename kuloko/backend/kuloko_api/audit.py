"""audit() — the single helper every auth event, permission denial, admin
action, query, and ingest goes through.

Writes are append-only by construction: the kuloko_api DB role holds
INSERT/SELECT on audit_log and nothing else (granted in migration 0001).

Each audit row is written in its own short transaction so a failing request
transaction can never roll back its audit trail, and an audit failure never
breaks the request — it is logged loudly instead.

WP-AC5a (Q-15): a row that touches a restricted case carries
`scope_case_ids`, and the reader (routers/audit_log.py) hides it from anyone
who is neither a member of one of those cases nor a custodian. Case actions
pass the scope explicitly. A row about a DOCUMENT (target_type "document")
is scoped automatically to the restricted cases that document (or its
parent) sits in at write time, so every existing document audit site —
download, details, purge, replace, holds, refusals — is case-scoped without
each one having to remember. Case NAMES are never written here (AC0 §3.3).
"""

import json
import logging
import uuid

from sqlalchemy import text

from .access import document_case_scope
from .db import get_engine
from .governance import parent_of

log = logging.getLogger("kuloko.audit")

_INSERT = text(
    """
    INSERT INTO audit_log
      (actor_user_id, action, target_type, target_id, ip, user_agent, detail, success,
       scope_case_ids)
    VALUES
      (:actor_user_id, :action, :target_type, :target_id, :ip, :user_agent,
       CAST(:detail AS jsonb), :success, CAST(:scope AS uuid[]))
    """
)


async def audit(
    action: str,
    *,
    actor_user_id: uuid.UUID | str | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    ip: str | None = None,
    user_agent: str | None = None,
    detail: dict | None = None,
    success: bool = True,
    scope_case_ids: list | None = None,
) -> None:
    params = {
        "actor_user_id": str(actor_user_id) if actor_user_id else None,
        "action": action,
        "target_type": target_type,
        "target_id": target_id,
        "ip": ip,
        "user_agent": user_agent,
        "detail": json.dumps(detail or {}, default=str),
        "success": success,
    }
    try:
        async with get_engine().begin() as conn:
            scope = sorted({str(c) for c in (scope_case_ids or []) if c})
            if target_type == "document" and target_id:
                names = sorted({target_id, parent_of(target_id)})
                scope = sorted(set(scope) | set(await document_case_scope(conn, names)))
            params["scope"] = scope or None
            await conn.execute(_INSERT, params)
    except Exception:
        # Never fail the request because auditing failed — but be loud.
        log.exception("audit write failed", extra={"audit_action": action})
