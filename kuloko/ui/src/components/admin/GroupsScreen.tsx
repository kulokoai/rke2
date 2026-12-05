"use client";

/**
 * WP6 — Groups & Permissions (wireframe `groups` screen) against the WP4
 * API. Layout follows the wireframe: group list on the left, permission
 * checklist (grouped by category, admin-only rows disabled with a chip) in
 * the middle, members on the right. Server enforces every rule shown here.
 *
 * WP-UX8 (β): re-laid as the wireframe's three panes (kuloko-admin-panes.css)
 * with the group name, Delete and Save in a detail header. Layout only — the
 * writers, guards and reason strings are unchanged.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, cp, type LabelVisibility, type ManagedCompartment } from "@/lib/api/controlPlane";
import { formatIdentity } from "@/lib/identity";
import { clearanceChipClass } from "@/lib/chips";
import { visibleLevels } from "@/lib/levels";
import { useDirtyState } from "@/lib/useDirtyState";
import { UnsavedBadge } from "@/components/ui/UnsavedBadge";
import { useOptionalAuth } from "@/components/providers/AuthSessionProvider";
import { Lock } from "lucide-react";
import { useApplianceProfile } from "@/lib/applianceProfile";
import { PageHelp } from "@/components/help/PageHelp";
import { cap, useTerms } from "@/lib/terms";

// WP-UX2.1a (UX2.1a-α, UI half). The server refuses every write against a
// system group — `reject_system_group` on PATCH, DELETE and all three PUT
// writers (groups.py, since a7f79df). This constant is the REASON shown on
// screen; the guarantee is the server's refusal, not this string.
//
// The idiom is `_resolve_upload_compartment`'s docstring, verbatim: "audited
// 403 (server-side claim; the UI hiding the selector is convenience)". A
// disabled control is a courtesy. It exists so an administrator is never told
// "Saved" for a write that did not happen — which is what this screen used to
// do, on the screen where permissions and compartment grants are assigned.
// WP-UX2.1a-1 (α′): the wording no longer claims a system group is wholly
// immutable, because Administrators' MEMBERSHIP is editable by design. Saying
// "can't be modified" next to a working members editor was the half of F1 that
// misled the tester. This is the reason shown on the controls that really are
// fixed — permissions and the clearance ceiling.
const SYSTEM_GROUP_REASON = "Fixed by seed — a system role's permissions and levels can't be changed.";
// Shown on the members list of the everyone-group, where membership is the part
// that is automatic. Distinct from the above on purpose: different rule.
const EVERYONE_MEMBERS_REASON = "All Users membership is automatic — every account belongs here.";

type Ceiling = { code: string; rank: number; display_label: string };

// WP-AC3b (Q-3): a role holds a SET of levels, ticked one by one — a higher
// level does not include the lower ones. The lowest level is everyone's
// implicitly, so it is never part of the edited set and never sent. No
// warning when a level is skipped (Tery, 2026-11-04: "Skipping a level is not
// suspicious.").
function grantedBeyondFloor(g: { levels: Ceiling[] }, lowestCode: string | undefined): Set<string> {
  return new Set(g.levels.map((l) => l.code).filter((c) => c !== lowestCode));
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** "Protected A, Protected B" (rank order), or null for none. */
function levelNames(levels: Ceiling[], lowestCode: string | undefined): string | null {
  const names = [...levels]
    .filter((l) => l.code !== lowestCode)
    .sort((x, y) => x.rank - y.rank)
    .map((l) => l.display_label);
  return names.length ? names.join(", ") : null;
}

type Group = {
  id: string;
  name: string;
  description: string | null;
  is_system: boolean;
  member_count: number;
  permissions: string[];
  // WP1a-4b (OAQ-4) / WP-AC3a (ε): the levels this group grants, a SET
  // (rank-ordered; empty = none). Written via PUT /api/groups/{id}/levels.
  levels: Ceiling[];
  // WP-C5.1: agent members (agent_group_members), surfaced on the same
  // groups.manage-gated GET; edited via the C4 agent_ids field on the
  // members PUT. Membership feeds compartment resolution only.
  agent_members: Array<{ id: string; name: string }>;
  // WP-UX4 (UX4-ε): the group's compartment grants. Rides the same
  // groups.manage-gated GET rather than /api/compartments/manage, which is
  // gated on the separate compartments.manage slug. WP-AC4b: a holder of
  // compartments.manage edits them here as label chips, through the C2 grant
  // endpoints themselves — still one write path.
  compartments?: Array<{ id: string; key: string; label: string }>;
};

// WP-AC4b: a label as this screen offers it (grant chips, default labels).
type LabelOption = { id: string; key: string; label: string; visibility?: LabelVisibility; active: boolean };

// WP-UX4 (UX4-α): a grantable permission, AS THE API SERVES IT. The screen no
// longer keeps its own copy of the slug list or of the descriptions.
type PermissionRow = { slug: string; description: string | null; admin_only: boolean };

type AgentRow = { id: string; name: string; enabled: boolean };

type Rung = { rank: number; code: string; display_label: string; description?: string | null; hidden?: boolean };

type AdminUser = {
  id: string;
  username: string;
  display_name: string | null;
  is_active: boolean;
  groups: string[];
  // GRP-06: effective clearance, already served by /api/users (max across groups).
  clearance?: { code: string; rank: number; display_label: string } | null;
};

// WP-UX4 (UX4-α/β): GROUPING ONLY. This map no longer decides which
// permissions exist — the API does (`permission_catalog` on GET /api/groups,
// straight from the `permissions` table). It decides only which heading a slug
// is filed under, and anything it does not recognise is filed under "Other".
//
// THAT FALLBACK IS THE POINT, and it is why this WP is not simply "add the
// seven". The previous shape was a hardcoded 22-slug catalog that the renderer
// iterated directly, so seven seeded slugs — compartments.manage,
// documents.compartment, documents.govern, documents.legalhold,
// documents.purge, models.manage, policies.manage — were not merely
// uncategorised, they were INVISIBLE and impossible to grant through the
// product. The screen even reported "22 granted" against 29 seeded, because
// the denominator was the size of this map (hand-check F5).
//
// Categorisation may lag a new slug. Visibility must not. Add slug 30 to the
// database and it appears, under "Other", the day it is seeded.
//
// Descriptions deliberately do NOT live here any more: they come from the
// `permissions` table, which is authoritative and had already drifted from the
// copy this file used to restate.
// DOC-07: slugs the wireframe defines (so they stay seeded) that no API
// route checks yet. source.upload.reindex is enforced by the Documents
// Retry action; source.upload.delete has no route.
const NOT_YET_ENFORCED = new Set(["source.upload.delete"]);

const SLUG_CATEGORIES: Array<{ category: string; slugs: string[] }> = [
  {
    category: "Query & Session",
    slugs: [
      "query.run",
      "query.history.view",
      "query.history.export",
      "query.feedback",
      "query.history.admin"
    ]
  },
  {
    category: "Prompts",
    slugs: [
      "prompt.use",
      "prompt.create.personal",
      "prompt.create.org",
      "prompt.create.system",
      "prompt.test"
    ]
  },
  {
    category: "Data Sources & Ingestion",
    slugs: ["source.view", "source.upload", "source.upload.delete", "source.upload.reindex"]
  },
  {
    // WP-UX4 (UX4-β). The five delegable records-stewardship slugs read as one
    // bundle, because that is how an administrator reasons about delegation:
    // documents.legalhold went to records officers rather than investigators as
    // an explicit WP-C6 decision, and none of that could be expressed here
    // before. compartments.manage sits with them — granting a compartment is
    // the same stewardship job as tagging a document into one.
    category: "Documents & Records",
    slugs: [
      "documents.compartment",
      "documents.govern",
      "documents.purge",
      "documents.legalhold",
      "compartments.manage"
    ]
  },
  {
    category: "Agents",
    slugs: ["agent.run", "agent.checkpoint.resolve", "agent.create", "agent.deploy"]
  },
  {
    category: "Administration",
    slugs: [
      "users.manage",
      "groups.manage",
      "audit.view",
      "models.manage",
      "policies.manage",
      "structured.manage"
    ]
  },
  {
    category: "Classification",
    slugs: ["classification.downgrade"]
  }
];

// Every slug this map claims to know, for the "Other" bucket to subtract.
const CATEGORISED_SLUGS = new Set(SLUG_CATEGORIES.flatMap((c) => c.slugs));
const OTHER_CATEGORY = "Other";

// WP-UX5 (UX5-β), hoisted for GRP-08: does a group confer administrative
// capability? Keyed on the slug, not on the group being named
// "Administrators" — a customer group holding groups.manage confers exactly
// the same thing, which is the distinction UX5-α's server-side guard is built
// around. ONE predicate: the removal/addition confirmation and the named
// administrator list both read it, so they cannot disagree about who counts.
function groupGrantsAdmin(group: Pick<Group, "name" | "permissions">): boolean {
  return group.name === "Administrators" || group.permissions.includes("groups.manage");
}

/**
 * GRP-09: the server's refusals, translated into what to do ON THIS SCREEN.
 * Only refusals we know are mapped; anything else is shown verbatim, so a new
 * server message is never hidden behind a guess. These are groups.manage
 * holders' own writes being refused — no no-oracle surface is involved.
 */
function explainGroupError(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  const raw = String(err.detail ?? err.message);
  // admin_floor.FLOOR_DETAIL. groups.manage is admin-only, so in practice the
  // only way to "add another account with groups.manage" is Administrators.
  if (raw.includes("without a second administrator")) {
    return (
      "This would leave fewer than two administrators. Add the new administrator to Administrators " +
      "and save that first, then remove the old one in a second save."
    );
  }
  if (raw === "Administrators cannot be emptied") {
    return "Administrators must keep at least one member. Add the replacement before removing the last one.";
  }
  const adminOnly = raw.match(/^admin-only slugs not grantable to this group: \[(.*)\]$/);
  if (adminOnly) {
    const slugs = adminOnly[1].replace(/'/g, "");
    return (
      `Only the Administrators role can hold: ${slugs}. Untick ${slugs.includes(",") ? "them" : "it"}, ` +
      "or add the person to Administrators instead."
    );
  }
  if (raw === "group name already exists") return "Another role already has that name.";
  return raw;
}

export function GroupsScreen() {
  const w = useTerms();
  const [groups, setGroups] = useState<Group[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  // WP-UX4 (UX4-α): the grantable set, from the API. Never a literal.
  const [catalog, setCatalog] = useState<PermissionRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedSlugs, setCheckedSlugs] = useState<Set<string>>(new Set());
  const [memberIds, setMemberIds] = useState<Set<string>>(new Set());
  const [agentMemberIds, setAgentMemberIds] = useState<Set<string>>(new Set());
  const [ladder, setLadder] = useState<Rung[]>([]);
  // WP-AC3b: the levels this group grants, as edited (the lowest level excluded).
  const [levelCodes, setLevelCodes] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const [busy, setBusy] = useState(false);
  // GRP-05: inline rename/description, keyed to the group it was opened on so
  // switching groups never carries a half-typed name across.
  const [renaming, setRenaming] = useState<{ id: string; name: string; description: string } | null>(null);
  // GRP-24: the clearance-level label editor. Its own write (PATCH
  // /api/classifications/{code}), never mixed into Save changes' diff.
  const [labelDraft, setLabelDraft] = useState<Record<string, { display_label: string; description: string }> | null>(
    null
  );
  // WP-AC3b (Q-26): the server's refusal for a Hide, shown on that level's row.
  const [hideError, setHideError] = useState<{ code: string; message: string } | null>(null);
  // The lowest level: everyone holds it, so it is never ticked, sent or hidden.
  const lowest = useMemo(
    () => ladder.reduce<Rung | null>((low, r) => (!low || r.rank < low.rank ? r : low), null),
    [ladder]
  );
  const lowestCode = lowest?.code;
  // Every picker and chip list on this screen leaves hidden levels out; only
  // the rename panel draws them, so they can be unhidden.
  const shownLevels = useMemo(() => visibleLevels(ladder), [ladder]);

  const selected = useMemo(
    () => groups.find((g) => g.id === selectedId) ?? null,
    [groups, selectedId]
  );
  // WP-C5.1: rows for the agent-members editor — the roster, plus any
  // current member the roster fetch didn't cover (degrades to read/remove
  // of existing members rather than hiding them).
  //
  // WP-UX4 (UX4-δ): disabled agents are filtered OUT — unless they are already
  // a member of this group, in which case they are rendered, checked, and
  // marked `disabled`.
  //
  // THIS FILTERS THE RENDERED ROSTER ONLY. It must never filter
  // `agentMemberIds`, and the members payload must keep being built from
  // `agentMemberIds` (see the save handler). The members PUT has WHOLE-SET
  // semantics for agents (WP-A1): populate `agent_ids` and the group's agent
  // membership becomes exactly that list. So if a hidden disabled member ever
  // dropped out of `agentMemberIds`, the next save that touches ANY agent
  // would evict it, report success, and leave no trace — which is precisely
  // the defect WP-A1 was written to fix (`checkpoint-desk` silently removed
  // from Administrators), reintroduced through the UI instead of the API.
  // Acceptance line 5 is the pin for this.
  const agentRows = useMemo(() => {
    const memberIdSet = new Set((selected?.agent_members ?? []).map((a) => a.id));
    const byId = new Map<string, { id: string; name: string; enabled: boolean }>();
    for (const a of agents) {
      // hide a disabled agent ONLY when it is not already a member
      if (!a.enabled && !memberIdSet.has(a.id)) continue;
      byId.set(a.id, { id: a.id, name: a.name, enabled: a.enabled });
    }
    for (const m of selected?.agent_members ?? []) {
      // a member the roster fetch didn't cover: show it, and treat an unknown
      // enabled-state as disabled so it is marked rather than silently normal
      if (!byId.has(m.id)) byId.set(m.id, { ...m, enabled: false });
    }
    return Array.from(byId.values()).sort((x, y) => x.name.localeCompare(y.name));
  }, [agents, selected]);
  // WP-UX4 (UX4-α): the rendered sections, derived from the API's catalog and
  // the grouping map — in that order of authority. Every slug the API returns
  // lands in exactly one section; anything the map does not know lands in
  // "Other" rather than disappearing. A category with no slugs in this API
  // response is not rendered at all, so the map may safely name a slug the
  // appliance has not seeded.
  // WP-AC5F-1: restricted cases switched off -> the two case slugs are not
  // offered (display only; nothing is revoked from a role that holds them).
  const applianceProfile = useApplianceProfile();
  const casesOn = applianceProfile?.features.restricted_cases ?? true;
  const permissionSections = useMemo(() => {
    const shown = casesOn ? catalog : catalog.filter((p) => !p.slug.startsWith("cases."));
    const bySlug = new Map(shown.map((p) => [p.slug, p]));
    const sections: Array<{ category: string; rows: PermissionRow[] }> = [];
    for (const { category, slugs } of SLUG_CATEGORIES) {
      const rows = slugs.map((s) => bySlug.get(s)).filter((r): r is PermissionRow => Boolean(r));
      if (rows.length) sections.push({ category, rows });
    }
    // THE FALLBACK. Anything the map has never heard of, in API order.
    const other = shown.filter((p) => !CATEGORISED_SLUGS.has(p.slug));
    if (other.length) sections.push({ category: OTHER_CATEGORY, rows: other });
    return sections;
  }, [catalog, casesOn]);

  // WP-UX5 (UX5-β): who am I, for the self-removal threshold. `me` is already
  // loaded app-wide by the session provider, so this costs no request.
  // Optional so the screen still mounts when rendered outside the provider
  // (unit tests); without it, self-removal simply falls back to the ordinary
  // confirmation — never to no confirmation.
  const auth = useOptionalAuth();
  const me = auth?.me ?? null;
  const myUserId = me?.id ?? null;
  const myUsername = me?.username ?? "";
  // GRP-21: `me.admin_count` (and the caller's own permissions) are loaded
  // once by the session provider. After a write that can change who is an
  // administrator, re-read them, or the page keeps saying "1 account can
  // administer this appliance" after the second one was just added.
  const refreshSession = useCallback(() => {
    void auth?.refresh?.();
  }, [auth]);

  // WP-AC4b (§4 step 11): a label-manager edits the group's labels here as
  // chips. Each tick is a call to THE grant writer — PUT/DELETE
  // /api/compartments/{id}/groups/{gid}, compartments.manage — the same
  // endpoints the Labels screen uses; there is no second writer (UX4-ε).
  // Without compartments.manage the chips stay read-only, as before.
  const canManageLabels = Boolean(auth?.hasPerm?.("compartments.manage"));
  const canAssignLabels = Boolean(auth?.hasPerm?.("documents.compartment"));
  const [labelCatalog, setLabelCatalog] = useState<LabelOption[]>([]);
  // WP-AC4b (§4 step 13): the group's default labels (its upload profile).
  // Its own write (PUT /api/groups/{id}/upload-profile), never part of Save
  // changes' diff.
  const [savedDefaults, setSavedDefaults] = useState<LabelOption[]>([]);
  const [defaultDraft, setDefaultDraft] = useState<Set<string>>(new Set());
  const [profileFailed, setProfileFailed] = useState(false);

  // The labels this screen may offer: every label for a label-manager (the
  // manage list), otherwise only those the caller may assign — never a name
  // the caller could not already see. Calls only what the caller holds the
  // slug for, so a plain role-manager makes no refused (audited) request.
  const loadLabelCatalog = useCallback(async () => {
    if (!canManageLabels && !canAssignLabels) {
      setLabelCatalog([]);
      return;
    }
    try {
      if (canManageLabels) {
        const data = await cp<{ compartments?: ManagedCompartment[] }>("/api/compartments/manage");
        setLabelCatalog(
          (Array.isArray(data?.compartments) ? data.compartments : []).map((c) => ({
            id: c.id, key: c.key, label: c.label, visibility: c.visibility,
            active: c.state ? c.state === "active" : c.active
          }))
        );
      } else {
        const data = await cp<{ compartments?: Array<{ id: string; key: string; label: string; visibility?: LabelVisibility }> }>(
          "/api/compartments");
        setLabelCatalog(
          (Array.isArray(data?.compartments) ? data.compartments : []).map((c) => ({ ...c, active: true }))
        );
      }
    } catch {
      setLabelCatalog([]);
    }
  }, [canManageLabels, canAssignLabels]);

  useEffect(() => {
    void loadLabelCatalog();
  }, [loadLabelCatalog]);

  const selectedGroupId = selected?.id ?? null;
  useEffect(() => {
    if (!selectedGroupId) return;
    let live = true;
    setProfileFailed(false);
    setSavedDefaults([]);
    setDefaultDraft(new Set());
    Promise.resolve()
      .then(() => cp<{ default_labels?: LabelOption[] }>(`/api/groups/${selectedGroupId}/upload-profile`))
      .then((data) => {
        if (!live) return;
        const labels = Array.isArray(data?.default_labels) ? data.default_labels : [];
        setSavedDefaults(labels);
        setDefaultDraft(new Set(labels.map((l) => l.id)));
      })
      .catch(() => {
        if (!live) return;
        setSavedDefaults([]);
        setDefaultDraft(new Set());
        setProfileFailed(true);
      });
    return () => { live = false; };
  }, [selectedGroupId]);

  async function toggleLabelGrant(label: LabelOption, held: boolean) {
    if (!selected) return;
    const group = selected;
    if (!window.confirm(
      held
        ? `Take the topic "${label.label}" from "${group.name}"? People in this role lose documents ` +
          "carrying it on their next query, unless another of their roles has it. Audited."
        : `Give the topic "${label.label}" to "${group.name}"? People in this role see documents ` +
          "carrying it (at levels they can see) on their next query. Audited."
    )) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let failure: string | null = null;
    try {
      await cp(`/api/compartments/${label.id}/groups/${group.id}`, held
        ? { method: "DELETE" }
        : { method: "PUT", body: "{}" });
    } catch (err) {
      failure = err instanceof ApiError ? String(err.detail ?? err.message) : "Changing the topic failed.";
    }
    // Reload BEFORE reporting: load() clears the error line.
    if (!failure) await load();
    if (failure) setError(failure);
    else setNotice(held
      ? `"${group.name}" no longer has "${label.label}". Audited.`
      : `"${group.name}" now has "${label.label}". Audited.`);
    setBusy(false);
  }

  async function saveDefaultLabels() {
    if (!selected) return;
    const group = selected;
    const ids = Array.from(defaultDraft);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cp(`/api/groups/${group.id}/upload-profile`, {
        method: "PUT",
        body: JSON.stringify({ default_label_ids: ids })
      });
      const byId = new Map(defaultChoices.map((l) => [l.id, l]));
      setSavedDefaults(ids.map((id) => byId.get(id)).filter((l): l is LabelOption => Boolean(l)));
      setNotice(ids.length
        ? `Default topics saved for "${group.name}". Audited.`
        : `Default topics cleared for "${group.name}". Audited.`);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Saving the default topics failed.");
    } finally {
      setBusy(false);
    }
  }

  // The chips a label-manager may tick: active labels, plus any the group
  // already holds (a dormant one can still be removed). Sorted by name.
  const heldLabelIds = new Set((selected?.compartments ?? []).map((c) => c.id));
  const grantChoices: LabelOption[] = (() => {
    const byId = new Map<string, LabelOption>();
    for (const c of labelCatalog) if (c.active || heldLabelIds.has(c.id)) byId.set(c.id, c);
    for (const c of selected?.compartments ?? []) if (!byId.has(c.id)) byId.set(c.id, { ...c, active: false });
    return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
  })();
  // Default-label choices: what the caller may see (catalog, the group's own
  // labels) plus whatever is already saved.
  const defaultChoices: LabelOption[] = (() => {
    const byId = new Map<string, LabelOption>();
    for (const c of labelCatalog) if (c.active) byId.set(c.id, c);
    for (const c of selected?.compartments ?? []) if (!byId.has(c.id)) byId.set(c.id, { ...c, active: true });
    for (const c of savedDefaults) if (!byId.has(c.id)) byId.set(c.id, { ...c, active: true });
    return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
  })();
  const defaultsDirty = !sameSet(defaultDraft, new Set(savedDefaults.map((l) => l.id)));
  // WP-UX5 (UX5-β): does THIS group confer administrative capability? See
  // groupGrantsAdmin — one predicate.
  const grantsAdmin = Boolean(selected && groupGrantsAdmin(selected));

  const isAdministrators = selected?.name === "Administrators";
  const isAllUsers = selected?.name === "All Users";
  // WP-UX2.1a (α, UI half). Was `isAdministrators || isAllUsers`, and the only
  // thing it fed was `disabled={busy || locked && isAllUsers && isAdministrators}`
  // — and a group can never be BOTH, so that conjunction was always false and
  // Save was never actually disabled. Now keyed off the server's own
  // `is_system` flag, which is the same predicate `reject_system_group` uses,
  // so the UI cannot drift from the guard by learning a new group name.
  const locked = Boolean(selected?.is_system);

  // WP-UX2.1a-1 (α′) — the UI's mirror of the server's per-writer guards, one
  // predicate each, named after the writer they gate. Previously a single
  // `locked` drove everything, which is how a permitted writer got blocked
  // alongside two refused ones. Keep these aligned with
  // backend/kuloko_api/group_guards.py; the server is still the authority and
  // refuses independently regardless of what these say.
  //
  //   permissions / levels  -> reject_system_group  : neither system group
  //   members (user_ids)    -> reject_everyone_group: All Users only
  //   members (agent_ids)   -> reject_system_group  : neither system group
  const canWritePermissions = !locked;
  const canWriteLevels = !locked;
  const canWriteMembers = !isAllUsers;          // Administrators IS editable
  const canWriteAgentMembers = !locked;
  const canSubmitAnything = canWritePermissions || canWriteMembers || canWriteLevels;
  // WP-A1 (A1-α): has the AGENT set actually been edited? The members PUT has
  // whole-set semantics for agents, so sending agent_ids unconditionally — as
  // this screen used to — evicts every agent the group holds whenever an admin
  // edits only its users. That happened for real: one save removed
  // `checkpoint-desk` from Administrators (docs/WP-Agent_Coverage_Probe.md 4b).
  // The server already treats an ABSENT agent_ids as "leave agents alone" (the
  // D8 idiom, groups.py:221, same shape as models.py:209); this is the half
  // that lets it apply. Baseline is the loaded membership, so no diffing
  // machinery is needed.
  const agentMembersChanged = useMemo(() => {
    const baseline = new Set((selected?.agent_members ?? []).map((a) => a.id));
    if (baseline.size !== agentMemberIds.size) return true;
    for (const id of agentMemberIds) {
      if (!baseline.has(id)) return true;
    }
    return false;
  }, [selected, agentMemberIds]);

  // The USER membership as loaded — recomputed from `users` exactly the way
  // the sync effect seeds `memberIds`. confirmMemberRemovals (UX5-β), the
  // members list (GRP-06) and the save preview (GRP-15) all diff against it.
  const baselineMemberIds = useMemo(
    () => new Set(selected ? users.filter((u) => u.groups.includes(selected.name)).map((u) => u.id) : []),
    [users, selected]
  );
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  // GRP-10 / GRP-16: member counts split active · deactivated. Deactivation
  // keeps memberships (users.py), so the raw row count included people the
  // list never showed. All Users is counted from the accounts themselves:
  // it grants nothing and its membership is written only by the create
  // paths, so "every account belongs here" is the meaning, and accounts
  // inserted by SQL fixtures never made the row count say so.
  const countMembers = useCallback(
    (ids: Iterable<string>) => {
      let active = 0;
      let deactivated = 0;
      for (const id of ids) {
        if (userById.get(id)?.is_active === false) deactivated += 1;
        else active += 1;
      }
      return { active, deactivated };
    },
    [userById]
  );
  const memberCountsFor = useCallback(
    (group: Group) => {
      if (!users.length) return { active: group.member_count, deactivated: 0 }; // /api/users failed
      if (group.is_system && group.name === "All Users") return countMembers(users.map((u) => u.id));
      return countMembers(users.filter((u) => u.groups.includes(group.name)).map((u) => u.id));
    },
    [users, countMembers]
  );
  const formatCounts = ({ active, deactivated }: { active: number; deactivated: number }) =>
    `${active} member${active === 1 ? "" : "s"}${deactivated ? ` · ${deactivated} deactivated` : ""}`;

  // GRP-08: WHO the "N accounts can administer this appliance" line counts —
  // active accounts in any group groupGrantsAdmin() accepts, with the groups
  // that confer it. Mirrors admin_floor._QUERY (active users × groups holding
  // groups.manage) from data this screen already loaded; groups.manage holders
  // can already see every membership here, so nothing new is disclosed.
  const adminPrincipals = useMemo(() => {
    const granting = new Set(groups.filter(groupGrantsAdmin).map((g) => g.name));
    return users
      .filter((u) => u.is_active)
      .map((u) => ({ user: u, via: u.groups.filter((g) => granting.has(g)) }))
      .filter((p) => p.via.length > 0);
  }, [groups, users]);

  // WP-UX2.1a (β) — site 3 of six. The editable state of this screen, as one
  // value, diffed against the baseline captured when a group is selected.
  const { dirty, markSaved, resetBaseline, confirmDiscard, dirtyRef } = useDirtyState(
    useMemo(
      () => ({ checkedSlugs, memberIds, agentMemberIds, levelCodes }),
      [checkedSlugs, memberIds, agentMemberIds, levelCodes]
    )
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const [groupData, userData, ladderData, agentData] = await Promise.all([
        cp<{ groups: Group[]; permission_catalog?: PermissionRow[] }>("/api/groups"),
        cp<{ users: AdminUser[] }>("/api/users").catch(() => ({ users: [] as AdminUser[] })),
        cp<{ classifications: Rung[] }>("/api/classifications").catch(
          () => ({ classifications: [] as Rung[] })
        ),
        // WP-C5.1: the agent roster for the members editor. Failure (e.g. a
        // caller without an agent-read slug) degrades to current members
        // only — never blocks the groups surface.
        cp<{ agents: AgentRow[] }>("/api/agents").catch(() => ({ agents: [] as AgentRow[] }))
      ]);
      setGroups(groupData.groups);
      // WP-UX4 (UX4-α): the catalog rides the same response (C5.1 precedent).
      // `?? []` so an older API simply renders nothing rather than throwing.
      setCatalog(groupData.permission_catalog ?? []);
      setUsers(userData.users);
      setLadder(ladderData.classifications);
      setAgents(agentData.agents);
      setSelectedId((prev) => prev ?? groupData.groups[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403
        ? "You do not have permission to manage roles."
        : "Failed to load roles.");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // WP-UX2.1a (β) — site 3. This effect used to reset every permission tick,
  // member checkbox and ceiling on ANY change to `selected` OR `users`. Because
  // `users` is refreshed by `load()`, a background refresh silently reverted an
  // administrator's in-progress edits with no warning and no trace. It still
  // syncs on a genuine group change (that is what it is for), but it will not
  // clobber unsaved work on a refresh of the same group. `dirtyRef` rather than
  // `dirty` deliberately: adding `dirty` to the deps would re-run this every
  // time the form becomes dirty, i.e. on every keystroke.
  const syncedGroupRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    const changedGroup = syncedGroupRef.current !== selected.id;
    if (!changedGroup && dirtyRef.current) return;
    syncedGroupRef.current = selected.id;

    const nextSlugs = new Set(selected.permissions);
    const nextMembers = new Set(
      users.filter((u) => u.groups.includes(selected.name)).map((u) => u.id)
    );
    const nextAgents = new Set((selected.agent_members ?? []).map((a) => a.id));
    const nextLevels = grantedBeyondFloor(selected, lowestCode);

    setCheckedSlugs(nextSlugs);
    setMemberIds(nextMembers);
    setAgentMemberIds(nextAgents);
    setLevelCodes(nextLevels);
    // Whatever we just loaded IS the saved state — so the screen starts clean.
    resetBaseline({
      checkedSlugs: nextSlugs,
      memberIds: nextMembers,
      agentMemberIds: nextAgents,
      levelCodes: nextLevels
    });
  }, [selected, users, lowestCode, dirtyRef, resetBaseline]);

  async function createGroup(event: React.FormEvent) {
    event.preventDefault();
    // GRP-20: creating selects the new group, which re-syncs the form — the
    // same destructive route as clicking another group in the list, so it asks
    // the same question (UX2 F9 fixed the list click; this path was missed).
    if (!confirmDiscard()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await cp<{ id: string }>("/api/groups", {
        method: "POST",
        body: JSON.stringify({ name: newGroupName.trim() })
      });
      setNewGroupName("");
      await load();
      setSelectedId(created.id);
    } catch (err) {
      setError(explainGroupError(err, "Create failed."));
    } finally {
      setBusy(false);
    }
  }

  async function saveRename(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || !renaming || renaming.id !== selected.id) return;
    const name = renaming.name.trim();
    const description = renaming.description.trim();
    const body: { name?: string; description?: string } = {};
    if (name !== selected.name) body.name = name;
    // "" clears the description server-side.
    if (description !== (selected.description ?? "")) body.description = description;
    if (!Object.keys(body).length) {
      setRenaming(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await cp(`/api/groups/${selected.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setRenaming(null);
      await load();
      setNotice(body.name ? `Renamed "${selected.name}" to "${name}".` : `Updated "${selected.name}".`);
    } catch (err) {
      setError(explainGroupError(err, "Rename failed."));
    } finally {
      setBusy(false);
    }
  }

  async function deleteGroup() {
    if (!selected || selected.is_system) return;
    if (!window.confirm(`Delete role "${selected.name}"? Everyone in it loses its permissions immediately.`)) return;
    setError(null);
    setNotice(null);
    try {
      await cp(`/api/groups/${selected.id}`, { method: "DELETE" });
      setSelectedId(null);
      await load();
      refreshSession(); // GRP-21: a deleted group may have conferred groups.manage
      setNotice(`Role "${selected.name}" deleted.`);
    } catch (err) {
      setError(explainGroupError(err, "Delete failed."));
    }
  }

  // GRP-24: relabel clearance levels. Display label and description only —
  // the API (and 0004's column-level grant) make rank and code immutable, so
  // nothing about who can read what changes. One PATCH per edited rung, each
  // audited server-side; on a failure part-way, say which ones did save.
  async function saveLabels(event: React.FormEvent) {
    event.preventDefault();
    if (!labelDraft) return;
    const edits = ladder
      .map((rung) => {
        const draft = labelDraft[rung.code];
        if (!draft) return null;
        const body: { display_label?: string; description?: string } = {};
        const label = draft.display_label.trim();
        const description = draft.description.trim();
        if (label && label !== rung.display_label) body.display_label = label;
        if (description !== (rung.description ?? "")) body.description = description;
        return Object.keys(body).length ? { rung, body } : null;
      })
      .filter((e): e is { rung: Rung; body: { display_label?: string; description?: string } } => e !== null);
    if (!edits.length) {
      setLabelDraft(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const saved: string[] = [];
    let failure: string | null = null;
    try {
      for (const { rung, body } of edits) {
        await cp(`/api/classifications/${encodeURIComponent(rung.code)}`, {
          method: "PATCH",
          body: JSON.stringify(body)
        });
        saved.push(body.display_label ?? rung.display_label);
      }
    } catch (err) {
      failure = explainGroupError(err, "Saving the level names failed.");
    }
    // Reload BEFORE reporting: load() clears the error line. Labels also show
    // in the clearance chips the session caches, so refresh that too.
    if (saved.length) {
      await load();
      refreshSession();
    }
    if (failure) {
      setError(saved.length ? `Saved: ${saved.join(", ")}. Not saved: ${failure}` : failure);
    } else {
      setLabelDraft(null);
      setNotice(`${cap(w.sensLevels)} updated: ${saved.join(", ")}.`);
    }
    setBusy(false);
  }

  // WP-AC3b (Q-26): hide or unhide a level. Its own write (PUT
  // /api/classifications/{code}/hidden, groups.manage, audited server-side),
  // never part of Save labels or Save changes. A refusal — the lowest level,
  // or a level still in use — is the server's sentence, shown as is on the
  // level's row.
  async function setLevelHidden(rung: Rung, hidden: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    setHideError(null);
    try {
      await cp(`/api/classifications/${encodeURIComponent(rung.code)}/hidden`, {
        method: "PUT",
        body: JSON.stringify({ hidden })
      });
      await load();
      setNotice(hidden ? `${rung.display_label} is hidden.` : `${rung.display_label} is shown again.`);
    } catch (err) {
      const message =
        err instanceof ApiError
          ? String(err.detail ?? err.message)
          : hidden ? "Hiding the level failed." : "Unhiding the level failed.";
      setHideError({ code: rung.code, message });
    } finally {
      setBusy(false);
    }
  }

  /**
   * WP-UX5 (UX5-β) — the removal confirmation. ONE code path, two thresholds.
   *
   * THE COUNT IS DIFFED FROM THE LOADED BASELINE, never from the payload. The
   * payload is the *after* state and cannot know what was there before, so a
   * count derived from it would report "removing 0" for the save that removed
   * everyone. The baseline is recomputed from `users` the same way the sync
   * effect seeds `memberIds` and the same way `agentMembersChanged` recomputes
   * the agent baseline — no new tracking machinery, and `useDirtyState`'s
   * baseline is deliberately not used because it is stored as an opaque
   * stableStringify() string that cannot be read back as a set.
   *
   * Thresholds, in increasing order of consequence:
   *   any removal            -> say how many, and from where
   *   removing an ADMIN      -> name the consequence explicitly
   *   removing YOURSELF      -> type the username; a click is too cheap
   *
   * Returns true when it is safe to proceed. Deliberately the same shape as
   * `confirmDiscard()` so both read `if (confirm…()) { …destroy… }`.
   */
  function confirmMemberRemovals(): boolean {
    if (!selected || !canWriteMembers) return true;
    if (typeof window === "undefined") return true;
    const baseline = baselineMemberIds;
    const removedIds = Array.from(baseline).filter((id) => !memberIds.has(id));
    const addedIds = Array.from(memberIds).filter((id) => !baseline.has(id));

    const nameOf = (id: string) => {
      const u = users.find((x) => x.id === id);
      return u ? formatIdentity(u.display_name, u.username) : "an account";
    };
    const bullets = (ids: string[]) =>
      ids.slice(0, 8).map((id) => `  • ${nameOf(id)}`).join("\n") +
      (ids.length > 8 ? `\n  • …and ${ids.length - 8} more` : "");

    // GRP-04: ADDING to a group that confers admin capability or a clearance
    // grant is as consequential as removing — one stray tick made a full
    // administrator, or raised someone to Protected C, with no question asked.
    // Same confirm path as removals, asked first; a plain group says nothing.
    // levelCodes is the grant as it will stand after this save (WP-AC3b: a set).
    const grantedRungs = shownLevels.filter((r) => levelCodes.has(r.code));
    if (addedIds.length && (grantsAdmin || grantedRungs.length)) {
      const n = addedIds.length;
      const lines = [`Adding ${n} member${n === 1 ? "" : "s"} to ${selected.name}:`, bullets(addedIds), ""];
      if (grantsAdmin) {
        lines.push("They will be able to manage users, roles and permissions.");
      }
      if (grantedRungs.length) {
        lines.push(
          `This role ${w.roleSees(grantedRungs.map((r) => r.display_label).join(", "))} — they will be able ` +
            `to read material at ${grantedRungs.length === 1 ? "that level" : "those levels"}.`
        );
      }
      if (!window.confirm(lines.join("\n"))) return false;
    }
    if (!removedIds.length) return true;   // a save removing nobody says nothing
    const removingSelf = myUserId ? removedIds.includes(myUserId) : false;
    // "Administrator" here means the capability, not the group's name — the
    // same distinction UX5-α's server-side guard counts on.
    const removingAdmin = grantsAdmin && removedIds.length > 0;

    const n = removedIds.length;
    const lines = [
      `This will remove ${n} member${n === 1 ? "" : "s"} from ${selected.name}:`,
      bullets(removedIds)
    ];
    if (removingAdmin) {
      lines.push(
        "",
        `${selected.name} grants administrative access (groups.manage).`,
        n === 1
          ? "That account will lose the ability to manage roles, users and permissions."
          : "Those accounts will lose the ability to manage roles, users and permissions."
      );
    }
    if (removingSelf) {
      lines.push(
        "",
        "ONE OF THEM IS YOU. You may lose access to this screen immediately.",
        `Type your username (${myUsername}) to confirm:`
      );
      const typed = window.prompt(lines.join("\n"), "");
      return typed !== null && typed.trim() === myUsername;
    }
    return window.confirm(lines.join("\n"));
  }

  async function saveChanges() {
    if (!selected) return;
    // WP-UX2.1a-1 (α′). This used to be `if (locked) return;` — which was
    // WRONG, and hand-check finding F1 is the record of it. One Save drives
    // THREE writers, and the server permits exactly one of them on a system
    // group (see docs/WP-UX2.1a-1_Assumptions_Confirmed.md §8.1):
    //
    //   PUT /members   user_ids populated -> Administrators: 200, WRITES
    //                                       All Users:      409
    //                  user_ids empty     -> 409 "cannot be emptied"
    //                  agent_ids present  -> 409 (WP-A1 delta)
    //   PUT /permissions                  -> 409 both system groups
    //   PUT /levels (was /ceiling)        -> 409 both system groups
    //
    // groups.py:180-182 calls the populated members PUT against Administrators
    // "the intended admin-management path ... as designed". Blocking Save
    // outright removed a capability the appliance is built around, and the
    // tester said so: "There has to be a 'Save' button here otherwise how
    // would you change the permission for any users."
    //
    // So: DO NOT bail, and DO NOT hide Save. Send only what the server accepts,
    // and report each writer separately — a single blanket "Saved …" covering a
    // refused write is the original defect.
    if (!canSubmitAnything) return;
    // WP-UX5 (UX5-β): confirm removals BEFORE writing. One code path, two
    // thresholds — a second confirmation pattern is how UX2.1a-β's predecessor
    // became six bespoke implementations.
    if (!confirmMemberRemovals()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    // What we actually attempted, so the result can name each writer instead of
    // asserting one blanket success.
    const wrote: string[] = [];
    const withheld: string[] = [];
    try {
      if (canWritePermissions) {
        await cp(`/api/groups/${selected.id}/permissions`, {
          method: "PUT",
          body: JSON.stringify({ slugs: Array.from(checkedSlugs) })
        });
        wrote.push("Permissions");
      } else if (!isAdministrators) {
        // Administrators is excluded from this note on purpose: its checklist
        // is inherently "all", so "unchanged" would be noise. All Users has a
        // real, editable-looking empty set, so silence there would mislead.
        withheld.push("permissions");
      }
      if (canWriteMembers) {
        // WP-C5.1: agents ride the SAME members PUT via the C4 agent_ids
        // field — whole-set semantics for both principal types, one write
        // path, server-enforced (groups.manage) and audited.
        // WP-A1 (A1-α): agent_ids is sent ONLY when the agent set changed.
        // Omitting it means "leave agents alone"; sending it means "make the
        // agent set exactly this". Do not reintroduce it unconditionally.
        const membersBody: { user_ids: string[]; agent_ids?: string[] } = {
          user_ids: Array.from(memberIds)
        };
        // WP-UX2.1a-1 (α′): agent_ids is refused on BOTH system groups
        // (reject_system_group, WP-A1 δ), and it rides the same PUT as
        // user_ids — so sending it on Administrators would 409 the members
        // write that IS permitted. Gate it, don't rely on the checkbox being
        // disabled.
        if (agentMembersChanged && canWriteAgentMembers) {
          membersBody.agent_ids = Array.from(agentMemberIds);
        }
        await cp(`/api/groups/${selected.id}/members`, {
          method: "PUT",
          body: JSON.stringify(membersBody)
        });
        wrote.push("Members");
      } else {
        withheld.push("membership");
      }
      // WP1a-4b (OAQ-4): the level write only when the set actually changed —
      // every PUT writes an audit row.
      const levelsChanged = !sameSet(levelCodes, grantedBeyondFloor(selected, lowestCode));
      if (levelsChanged && canWriteLevels) {
        // WP-AC3b (Q-3): exactly the ticked levels, in rank order — B without
        // A is a valid set. The lowest level is implicit and not sent.
        await cp(`/api/groups/${selected.id}/levels`, {
          method: "PUT",
          body: JSON.stringify({ codes: ladder.filter((r) => levelCodes.has(r.code)).map((r) => r.code) })
        });
        wrote.push("Clearance levels");
      } else if (levelsChanged) {
        // Only mentioned when the user actually changed it — an untouched set
        // is not something to report as "unchanged".
        withheld.push("clearance levels");
      }
      // WP-UX2.1a (β): force the sync effect to re-run after the reload, so the
      // dirty baseline is re-captured from what the SERVER now holds rather
      // than from what we hoped we sent. Clearing the ref is what re-arms it —
      // the effect skips same-group re-runs while dirty, which is the whole
      // point of site 3, and a save must escape that.
      syncedGroupRef.current = null;
      await load();
      markSaved();
      refreshSession(); // GRP-21: membership/permission writes move admin_count
      // WP-UX2.1a-1 (α′). Report PER WRITER. The old line was
      //   `Saved "${name}" — changes take effect immediately.`
      // which on Administrators was simultaneously TRUE about members and
      // MISLEADING about permissions — hand-check F1. A non-system group still
      // reads as one sentence because for it every writer really did run.
      const wroteText = wrote.length
        ? `${wrote.join(" and ")} updated`
        : "Nothing to save";
      const withheldText = withheld.length
        ? ` ${withheld.join(" and ")} unchanged — system role.`
        : "";
      setNotice(
        locked
          ? `${wroteText} for "${selected.name}".${withheldText}`
          : `Saved "${selected.name}" — changes take effect immediately.`
      );
    } catch (err) {
      const why = explainGroupError(err, "Save failed.");
      // The permissions PUT runs on every save of an ordinary group, changed or
      // not; re-writing an identical set is not something to report as saved.
      const permsChanged =
        checkedSlugs.size !== selected.permissions.length ||
        selected.permissions.some((s) => !checkedSlugs.has(s));
      const landed = wrote.filter((w) => w !== "Permissions" || permsChanged);
      if (landed.length) {
        // GRP-14: the writers run in sequence, so a refusal on the second
        // one leaves the first one SAVED (and audited). Saying only the error
        // let the admin believe nothing had changed. Name what landed, then
        // reload and re-baseline from the server — the same re-arm as the
        // success path — so the form shows what is really saved rather than
        // a half-true dirty state. load() clears the error line, so it runs
        // first.
        syncedGroupRef.current = null;
        await load();
        refreshSession();
        setError(
          `${landed.join(" and ")} saved for "${selected.name}". Not saved: ${why} ` +
            "The screen now shows what is saved."
        );
      } else {
        // Nothing was written: keep the admin's edits so they can fix and retry.
        setError(why);
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleSlug(slug: string, adminOnly: boolean) {
    // WP-UX2.1a (α): `locked` added — the greyed-out rule now covers both
    // system groups, not just Administrators.
    if (adminOnly || isAdministrators || locked) return; // greyed-out rule, mirrored
    setCheckedSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  // WP-UX8 (β): Select all / Clear all. The same greyed-out rule as
  // toggleSlug, applied to the whole catalog: they touch ONLY the slugs a
  // single tick could touch. An admin-only slug is never added, and one the
  // group somehow already holds is never removed — a bulk control must not do
  // what the row-level control refuses to.
  const canBulkEdit = canWritePermissions && !isAdministrators;
  const grantableSlugs = useMemo(
    () => catalog.filter((p) => !p.admin_only).map((p) => p.slug),
    [catalog]
  );
  function selectAllSlugs() {
    if (!canBulkEdit) return;
    setCheckedSlugs((prev) => new Set([...prev, ...grantableSlugs]));
  }
  function clearAllSlugs() {
    if (!canBulkEdit) return;
    const grantable = new Set(grantableSlugs);
    setCheckedSlugs((prev) => new Set([...prev].filter((s) => !grantable.has(s))));
  }

  // WP-UX8 (β): list filters. Display only — they never touch the edited
  // sets, so a filtered-out member is still a member and still saved.
  const [groupQuery, setGroupQuery] = useState("");
  const [memberQuery, setMemberQuery] = useState("");
  const visibleGroups = useMemo(() => {
    const q = groupQuery.trim().toLowerCase();
    return q ? groups.filter((g) => g.name.toLowerCase().includes(q)) : groups;
  }, [groups, groupQuery]);
  const systemGroups = visibleGroups.filter((g) => g.is_system);
  const otherGroups = visibleGroups.filter((g) => !g.is_system);
  // GRP-06: the members column used to be ONE checkbox list of every active
  // account, with members only the ticked ones mixed in alphabetically — read,
  // reasonably, as "the members". Now two lists over the SAME `memberIds` set
  // (one editor, one members PUT, nothing new to keep in sync):
  //   - who is in the group: loaded members plus pending additions, with a
  //     pending removal kept in place (unticked, marked) rather than vanishing;
  //   - add members: active accounts that are not, and were not, members.
  // GRP-10: deactivated members are listed (greyed, marked, still removable)
  // instead of being counted but invisible. They are never offered for adding.
  const matchesMemberQuery = useCallback(
    (u: AdminUser) => {
      const q = memberQuery.trim().toLowerCase();
      return !q || `${u.display_name ?? ""} ${u.username}`.toLowerCase().includes(q);
    },
    [memberQuery]
  );
  const currentMemberRows = useMemo(
    () => users.filter((u) => (memberIds.has(u.id) || baselineMemberIds.has(u.id)) && matchesMemberQuery(u)),
    [users, memberIds, baselineMemberIds, matchesMemberQuery]
  );
  const addableRows = useMemo(
    () =>
      users.filter(
        (u) => u.is_active && !memberIds.has(u.id) && !baselineMemberIds.has(u.id) && matchesMemberQuery(u)
      ),
    [users, memberIds, baselineMemberIds, matchesMemberQuery]
  );
  const toggleMember = (id: string) =>
    setMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // GRP-15: what this save will do, in people and plain language, before it
  // happens — the wireframe's "Saving changes will affect N users". Computed
  // from the loaded baseline vs the form, only for writers that will run.
  // "Gain/lose" is relative to THIS group: a person keeps anything another of
  // their groups also grants, and the preview says so rather than overclaim.
  const savePreview = useMemo(() => {
    if (!selected || !dirty) return null;
    const describe = (slug: string) => catalog.find((p) => p.slug === slug)?.description || slug;
    const baseSlugs = new Set(selected.permissions);
    const gained = canWritePermissions ? [...checkedSlugs].filter((s) => !baseSlugs.has(s)) : [];
    const lost = canWritePermissions ? [...baseSlugs].filter((s) => !checkedSlugs.has(s)) : [];
    const joining = canWriteMembers ? [...memberIds].filter((id) => !baselineMemberIds.has(id)) : [];
    const leaving = canWriteMembers ? [...baselineMemberIds].filter((id) => !memberIds.has(id)) : [];
    const staying = [...memberIds].filter((id) => baselineMemberIds.has(id)).length;
    const oldLevels = grantedBeyondFloor(selected, lowestCode);
    const namesOf = (codes: Set<string>) =>
      ladder.filter((r) => codes.has(r.code)).map((r) => r.display_label).join(", ") || "none";
    const ceiling =
      canWriteLevels && !sameSet(levelCodes, oldLevels) ? `${namesOf(oldLevels)} → ${namesOf(levelCodes)}` : null;
    const nameOf = (id: string) => {
      const u = userById.get(id);
      return u ? formatIdentity(u.display_name, u.username) : "an account";
    };
    const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
    const lines: string[] = [];
    if (gained.length) lines.push(`${people(staying)} in this role will gain: ${gained.map(describe).join("; ")}.`);
    if (lost.length) lines.push(`${people(staying)} in this role will lose: ${lost.map(describe).join("; ")}.`);
    if (ceiling) lines.push(`Levels ${people(staying)} can see: ${ceiling}.`);
    if (joining.length) {
      lines.push(`Joining (${joining.length}): ${joining.map(nameOf).join(", ")} — everything this role gives.`);
    }
    if (leaving.length) {
      lines.push(`Leaving (${leaving.length}): ${leaving.map(nameOf).join(", ")} — they lose what this role gives.`);
    }
    if (canWriteAgentMembers && agentMembersChanged) lines.push("Agent members change (topic access only).");
    return lines.length ? lines : null;
  }, [
    selected, dirty, catalog, checkedSlugs, memberIds, baselineMemberIds, levelCodes, lowestCode, ladder, userById,
    canWritePermissions, canWriteMembers, canWriteLevels, canWriteAgentMembers, agentMembersChanged
  ]);

  // GRP-10/16: the selected group's counts — from the form's `memberIds` so a
  // pending edit shows, except All Users, which is counted from the accounts.
  const selectedCounts =
    selected && isAllUsers ? memberCountsFor(selected) : countMembers(memberIds);
  const adminOnlyCount = catalog.filter((p) => p.admin_only).length;

  // GRP-06/GRP-10: one row shape for both member lists. The checkbox is the
  // add/remove control in both, so there is still exactly one editor of
  // `memberIds` and the label still names the person (getByLabelText-able).
  function renderMemberRow(user: AdminUser, opts: { isMember: boolean; pending: "adding" | "removing" | null }) {
    const name = formatIdentity(user.display_name, user.username);
    return (
      <label
        key={user.id}
        className={[
          "k-groups-member",
          opts.isMember ? "is-member" : "",
          user.is_active ? "" : "k-gap-grp-inactive",
          opts.pending ? `k-gap-grp-${opts.pending}` : ""
        ].filter(Boolean).join(" ")}
      >
        <input
          type="checkbox"
          checked={opts.isMember}
          // WP-UX2.1a-1 (α′): only the everyone-group refuses a
          // members write. Administrators is editable — F1.
          disabled={!canWriteMembers}
          title={!canWriteMembers ? EVERYONE_MEMBERS_REASON : undefined}
          onChange={() => toggleMember(user.id)}
        />
        <span className="k-groups-avatar" aria-hidden="true">
          {initialsOf(user.display_name || user.username)}
        </span>
        <span className="k-groups-member-name">{name}</span>
        {/* GRP-06: effective clearance, the max across ALL their groups. */}
        {user.clearance ? (
          <span className={clearanceChipClass(user.clearance.rank)}>{user.clearance.display_label}</span>
        ) : null}
        {!user.is_active ? <span className="k-chip k-chip-slate">deactivated</span> : null}
        {opts.pending ? <span className="k-chip k-chip-amber">{opts.pending}</span> : null}
      </label>
    );
  }

  function renderGroupCard(group: Group) {
    const isSelected = group.id === selectedId;
    return (
      <button
        key={group.id}
        type="button"
        className={isSelected ? "k-groups-card is-selected" : "k-groups-card"}
        aria-pressed={isSelected}
        // WP-UX2.1a (β) — site 3's destructive route: switching group
        // throws away everything ticked on this one.
        onClick={() => {
          if (group.id === selectedId) return;
          if (!confirmDiscard()) return;
          // GRP-19: a "Saved "A"" left showing on group B is a false signal
          // on the screen that grants access (same class as UX2 F15).
          setNotice(null);
          setError(null);
          setLabelDraft(null);
          setHideError(null);
          setSelectedId(group.id);
        }}
      >
        {group.is_system ? (
          <Lock size={13} aria-label="system group" className="k-groups-card-lock" />
        ) : null}
        <span className="k-groups-card-body">
          <span className="k-groups-card-name">{group.name}</span>
          <span className="k-groups-card-meta">
            {group.is_system && group.name === "Administrators"
              ? "All permissions"
              : `${group.permissions.length} permissions`}{" "}
            · {formatCounts(memberCountsFor(group))}
            {group.agent_members?.length
              ? ` · ${group.agent_members.length} agent${group.agent_members.length === 1 ? "" : "s"}`
              : ""}
            {levelNames(group.levels, lowestCode) ? ` · grants ${levelNames(group.levels, lowestCode)}` : ""}
          </span>
        </span>
      </button>
    );
  }

  // WP-UX8 (β): three panes, after the wireframe's Groups screen — group list ·
  // permission checklist · access + members rail. Layout only: every control,
  // guard, label and reason string below is the one this screen already had.
  return (
    <div className="k-os-admin k-groups">
      <div className="k-groups-pagehead">
        <div>
          <h1 className="k-page-title">Roles &amp; permissions</h1>
          {me?.admin_count != null ? (
            <p className="k-muted" data-testid="admin-capability-count">
              {me.admin_count === 1
                ? "1 account can administer this appliance"
                : `${me.admin_count} accounts can administer this appliance`}
            </p>
          ) : null}
          {/* GRP-08: name them. Rendered only where the count is (admin_count
              is served to groups.manage holders only), so it widens nothing. */}
          {me?.admin_count != null && adminPrincipals.length ? (
            <details className="k-gap-grp-admins" data-testid="admin-principals">
              <summary>Who?</summary>
              <ul>
                {adminPrincipals.map(({ user, via }) => (
                  <li key={user.id}>
                    {formatIdentity(user.display_name, user.username)}{" "}
                    <span className="k-muted">(via {via.join(", ")})</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
        <div className="k-groups-flash">
          {error ? <p className="k-chip k-chip-red">{error}</p> : null}
          {notice ? <p className="k-muted">{notice}</p> : null}
        </div>
      </div>
      <div className="k-help-row">
        <PageHelp topic="roles" levels={ladder} />
        <PageHelp topic="levels" levels={ladder} />
      </div>

      {/* Terminology ruling (2026-11-06): the levels get their own visible
          home. Renaming or hiding a level affects everyone, so it no longer
          sits inside one role's panel. Same form, same writes. */}
      <section className="k-card k-levels-card" id="levels-card" data-testid="levels-card" aria-label={cap(w.sensLevels)}>
        <h2 className="k-heading">{cap(w.sensLevels)}</h2>
        <p className="k-muted k-levels-lead">
          Every document has exactly one. A role sees the levels ticked on it, below.
        </p>
        {ladder.length && !labelDraft ? (
          <ol className="k-levels-list">
            {ladder.map((r) => (
              <li key={r.code} className={r.hidden ? "is-hidden" : undefined}>
                <span className={clearanceChipClass(Math.min(Math.max(r.rank, 0), 3))}>{r.display_label}</span>
                {r.code === lowestCode ? <span className="k-muted"> base level: everyone</span> : null}
                {r.hidden ? <span className="k-muted"> not in use</span> : null}
                {r.description ? <span className="k-muted"> — {r.description}</span> : null}
              </li>
            ))}
          </ol>
        ) : null}
        {/* GRP-24: seeds.py always called these labels "admin-editable
            defaults" (private-sector installs relabel), and nothing
            could edit them. Labels and descriptions only — the levels,
            their order and who can read what never change here. */}
        {ladder.length ? (
          labelDraft ? (
            <form className="k-gap-grp-labels" onSubmit={saveLabels} aria-label={`Rename ${w.sensLevels}`}>
              <p className="k-groups-hint">
                These names are shown everywhere on the appliance. Renaming a level never changes its
                rank or who can read what. A level nothing uses can be hidden: it leaves every picker
                and filter until you unhide it.
              </p>
              {ladder.map((rung) => {
                const draft = labelDraft[rung.code] ?? { display_label: "", description: "" };
                const setDraft = (patch: Partial<typeof draft>) =>
                  setLabelDraft({ ...labelDraft, [rung.code]: { ...draft, ...patch } });
                return (
                  <div
                    key={rung.code}
                    className={rung.hidden ? "k-gap-grp-label-row is-hidden" : "k-gap-grp-label-row"}
                    data-testid={`level-row-${rung.code}`}
                  >
                    <div className="k-gap-grp-label-row-head">
                      <span className="k-mono k-gap-grp-slug-code">{rung.code}</span>
                      {rung.hidden ? <span className="k-chip k-chip-slate">hidden</span> : null}
                      {/* WP-AC3b (Q-26): the only place a hidden level is
                          drawn, so it can be unhidden. The lowest level is
                          everyone's and has no Hide. */}
                      {rung.code !== lowestCode ? (
                        <button
                          type="button"
                          className="k-groups-link"
                          disabled={busy}
                          aria-label={`${rung.hidden ? "Unhide" : "Hide"} ${rung.display_label}`}
                          onClick={() => setLevelHidden(rung, !rung.hidden)}
                        >
                          {rung.hidden ? "Unhide" : "Hide"}
                        </button>
                      ) : null}
                    </div>
                    {hideError?.code === rung.code ? (
                      <p className="k-chip k-chip-red" role="alert" data-testid="level-hide-error">
                        {hideError.message}
                      </p>
                    ) : null}
                    <input
                      className="k-input"
                      aria-label={`Name for ${rung.code}`}
                      value={draft.display_label}
                      maxLength={64}
                      onChange={(e) => setDraft({ display_label: e.target.value })}
                    />
                    <input
                      className="k-input"
                      aria-label={`Description for ${rung.code}`}
                      placeholder="Description (optional)"
                      value={draft.description}
                      maxLength={512}
                      onChange={(e) => setDraft({ description: e.target.value })}
                    />
                  </div>
                );
              })}
              <div className="k-groups-rename-actions">
                <button
                  className="k-btn k-btn-primary k-btn-sm"
                  type="submit"
                  disabled={busy || ladder.some((r) => !(labelDraft[r.code]?.display_label ?? "").trim())}
                >
                  Save names
                </button>
                <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => { setLabelDraft(null); setHideError(null); }}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="k-groups-link k-gap-grp-labels-open"
              onClick={() =>
                setLabelDraft(
                  Object.fromEntries(
                    ladder.map((r) => [r.code, { display_label: r.display_label, description: r.description ?? "" }])
                  )
                )
              }
            >
              Rename {w.sensLevels}
            </button>
          )
        ) : null}
      </section>


      {/* The frame IS the card — the existing primitive, not a second one. */}
      <div className="k-card">
        <div className="k-groups-frame">
          {/* ── Pane 1: group list ── */}
          <aside className="k-groups-list" aria-label="Roles" data-testid="group-list">
            <div className="k-groups-list-head">
              <span className="k-groups-pane-title">Roles</span>
            </div>
            <form onSubmit={createGroup} className="k-groups-new">
              <input
                className="k-input"
                placeholder="New role name"
                aria-label="New role name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
              />
              <button
                className="k-btn k-btn-primary k-btn-sm"
                type="submit"
                disabled={busy || newGroupName.trim().length < 2}
              >
                + New role
              </button>
            </form>
            <div className="k-groups-list-scroll">
              <input
                type="search"
                className="k-input k-groups-search"
                placeholder="Search roles…"
                aria-label="Search roles"
                value={groupQuery}
                onChange={(e) => setGroupQuery(e.target.value)}
              />
              {systemGroups.length ? (
                <>
                  <div className="k-groups-section">System</div>
                  {systemGroups.map(renderGroupCard)}
                </>
              ) : null}
              {otherGroups.length ? (
                <>
                  <div className="k-groups-section">Your roles</div>
                  {otherGroups.map(renderGroupCard)}
                </>
              ) : null}
              {!visibleGroups.length && groups.length ? (
                <p className="k-muted k-groups-empty">No role matches “{groupQuery.trim()}”.</p>
              ) : null}
            </div>
          </aside>
  
          {!selected ? (
            <section className="k-groups-detail">
              <p className="k-muted k-groups-empty">Select a role.</p>
            </section>
          ) : (
            <section className="k-groups-detail" aria-label={`${selected.name} settings`}>
              {/* ── Detail header: name, meta, actions ── */}
              <header className="k-groups-detail-head">
                <div className="k-groups-detail-id">
                  {renaming && renaming.id === selected.id ? (
                    // GRP-05: rename / describe in place. A separate write
                    // (PATCH /api/groups/{id}) from Save changes, so it is
                    // saved by its own button and never mixed into that diff.
                    <form className="k-groups-rename" onSubmit={saveRename} aria-label="Rename role">
                      <input
                        className="k-input"
                        aria-label="Group name"
                        value={renaming.name}
                        onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                        maxLength={128}
                        autoFocus
                      />
                      <input
                        className="k-input"
                        aria-label="Group description"
                        placeholder="What is this role for? (optional)"
                        value={renaming.description}
                        onChange={(e) => setRenaming({ ...renaming, description: e.target.value })}
                        maxLength={512}
                      />
                      <div className="k-groups-rename-actions">
                        <button
                          className="k-btn k-btn-primary k-btn-sm"
                          type="submit"
                          disabled={busy || renaming.name.trim().length < 2}
                        >
                          Save name
                        </button>
                        <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={() => setRenaming(null)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                  <>
                  <div className="k-groups-detail-title">
                    <h2 className="k-groups-detail-name">{selected.name}</h2>
                    {!selected.is_system ? (
                      <button
                        type="button"
                        className="k-groups-link k-groups-rename-btn"
                        onClick={() =>
                          setRenaming({ id: selected.id, name: selected.name, description: selected.description ?? "" })
                        }
                      >
                        Rename
                      </button>
                    ) : null}
                  </div>
                  <div className="k-groups-detail-meta">
                    {selected.is_system ? "System role · " : ""}
                    {formatCounts(selectedCounts)}
                    {agentMemberIds.size
                      ? ` · ${agentMemberIds.size} agent${agentMemberIds.size === 1 ? "" : "s"}`
                      : ""}
                    {levelNames(selected.levels, lowestCode)
                      ? ` · ${w.roleSees(levelNames(selected.levels, lowestCode) ?? "")}`
                      : ""}
                  </div>
                  {/* GRP-01: the seeded/entered description was loaded but never shown. */}
                  {selected.description ? (
                    <p className="k-groups-detail-meta" data-testid="group-description">{selected.description}</p>
                  ) : null}
                  </>
                  )}
                </div>
                <div className="k-groups-detail-actions">
                  {/* WP-UX2.1a (β): the indicator half — same badge, same
                      component, at all six sites. */}
                  {canSubmitAnything ? <UnsavedBadge dirty={dirty} /> : null}
                  {!selected.is_system ? (
                    <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={deleteGroup}>
                      Delete role
                    </button>
                  ) : null}
                  <button
                    className="k-btn k-btn-primary k-btn-sm"
                    type="button"
                    onClick={saveChanges}
                    // WP-UX2.1a-1 (α′): enabled whenever ANY writer is permitted, so
                    // Administrators keeps its members editor. `3100f75` had
                    // `busy || locked`, which disabled Save on Administrators and
                    // removed a capability the server supports — hand-check F1. Only
                    // All Users, where all three writers are refused, has no Save.
                    disabled={busy || !canSubmitAnything}
                    title={!canSubmitAnything ? EVERYONE_MEMBERS_REASON : undefined}
                  >
                    {busy ? "Saving..." : "Save changes"}
                  </button>
                </div>
              </header>
  
              {/* WP-UX2.1a (α, UI half). The reason is stated ONCE, visibly,
                  next to the controls it disables. Before this, the controls
                  were live, Save was enabled, and the screen reported
                  "Saved" for a write the server had refused. */}
              {locked ? (
                <p
                  className="k-chip k-chip-navy k-groups-locked"
                  data-testid="system-group-locked"
                  role="note"
                >
                  {SYSTEM_GROUP_REASON}{" "}
                  {isAdministrators
                    ? "Administrators hold every permission but one by definition: cases.custodian is never theirs, so an administrator cannot see restricted cases (separation of duties). Its levels are fixed by seed. Membership IS editable here — that is how you add or remove an administrator."
                    : "All Users contains every account by construction, so its membership, permissions and levels are all fixed by seed."}
                </p>
              ) : null}
              {/* GRP-02: a new account lands only here, and this group grants
                  nothing — the first thing every admin trips over. */}
              {isAllUsers ? (
                <p className="k-groups-hint" data-testid="all-users-grants-nothing">
                  All Users grants no permissions and nothing beyond the base level — it is only a baseline. A new
                  account can do nothing until you add it to another role.
                </p>
              ) : null}
  
              <div className="k-groups-detail-body">
                {/* ── Pane 2: permission checklist ── */}
                <div className="k-groups-perms">
                  <div className="k-groups-perms-head">
                    <h3 className="k-groups-pane-title">
                      What people in this role can do{" "}
                      <span className="k-groups-count">
                        {/* WP-UX4 (UX4-α): the denominator is the API's count, not a
                            literal. It used to be the size of the hardcoded map, which
                            is why the screen said "22 granted" on an appliance seeding
                            29 — a number that was true about the component and false
                            about the product. */}
                        ({isAdministrators ? "all" : checkedSlugs.size} of {catalog.length} granted
                        {/* GRP-12: the audit asked for "n of 22 grantable"; the
                            "of {catalog.length} granted" denominator is pinned
                            by WP-UX4's catalog test, so the admin-only share is
                            stated beside it instead of replacing it. */}
                        {!locked && adminOnlyCount ? ` · ${adminOnlyCount} admin only` : ""})
                      </span>
                    </h3>
                    {canBulkEdit ? (
                      <div className="k-groups-bulk">
                        <button type="button" className="k-groups-link" onClick={selectAllSlugs}>
                          Select all
                        </button>
                        <button type="button" className="k-groups-link" onClick={clearAllSlugs}>
                          Clear all
                        </button>
                      </div>
                    ) : null}
                  </div>
                  {/* GRP-12: the reason greyed rows can't be ticked was a hover
                      tooltip only, and "admin only" reads as "only admins can
                      grant this". Said once, visibly, where it applies. */}
                  {!locked && adminOnlyCount ? (
                    <p className="k-groups-hint" data-testid="admin-only-note">
                      Permissions marked &ldquo;admin only&rdquo; can be held only by the Administrators role. To
                      give someone one of them, add that person to Administrators.
                    </p>
                  ) : null}
                  {permissionSections.map((section) => (
                    <section key={section.category} className="k-groups-category">
                      <div className="k-groups-category-head">{section.category === "Classification" ? w.sens : section.category}</div>
                      {section.rows.map(({ slug, description, admin_only: adminOnly }) => {
                        // WP-UX2.1a (α): `|| locked` is the addition — All Users
                        // was fully editable here and its Save wrote for real
                        // (the a7f79df finding). Admin-only stays a separate
                        // reason, so the tooltip still says which rule applies.
                        const disabled = (Boolean(adminOnly) && !isAdministrators) || locked;
                        const checked = isAdministrators || checkedSlugs.has(slug);
                        return (
                          <label
                            key={slug}
                            title={
                              locked
                                ? SYSTEM_GROUP_REASON
                                : disabled
                                  ? "Admin-only — cannot be given to this role"
                                  : undefined
                            }
                            // WP-UX8 (β): the wireframe's two-line row — mono slug
                            // over its description — now that the checklist has its
                            // own pane. UX4-γ's complaint (F7) was a five-line
                            // wrap in a NARROW column; this pane is wide, so the
                            // description reads as one line under its slug. The
                            // admin-only chip stays at the END of the row.
                            className={[
                              "k-groups-slug",
                              disabled ? "is-disabled" : "",
                              disabled || isAdministrators ? "is-fixed" : ""
                            ].filter(Boolean).join(" ")}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled || isAdministrators}
                              onChange={() => toggleSlug(slug, Boolean(adminOnly))}
                            />
                            {/* GRP-11: the plain-language description leads; the slug
                                follows, small, still visible so audit-log entries
                                (which name slugs) can be matched to a row. A row
                                with no description falls back to the slug alone. */}
                            <span className="k-groups-slug-text k-gap-grp-slug-text">
                              {/* WP-UX4 (UX4-α): from the `permissions` table, not
                                  restated here. The component's own copy had already
                                  drifted from the database's. */}
                              {description || NOT_YET_ENFORCED.has(slug) ? (
                                <span className="k-gap-grp-slug-desc">
                                  {description ?? ""}
                                  {/* DOC-07: seeded and grantable, but no route checks
                                      it yet — say so rather than let a grant look
                                      like it adds a button. */}
                                  {NOT_YET_ENFORCED.has(slug) ? " (not yet available — grants nothing today)" : ""}
                                </span>
                              ) : null}
                              <span className="k-mono k-gap-grp-slug-code">{slug}</span>
                            </span>
                            {adminOnly ? (
                              <span className="k-chip k-chip-slate k-groups-slug-chip">
                                admin only
                              </span>
                            ) : <span />}
                          </label>
                        );
                      })}
                    </section>
                  ))}
                </div>
  
                {/* ── Pane 3: access + members ── */}
                <div className="k-groups-rail">
                  {/* What this group can SEE: clearance PLUS compartments. This
                      is the slot the wireframe gives to source assignment; the
                      appliance's access axes are these two. */}
                  <div className="k-groups-rail-block">
                    <div className="k-groups-pane-title">Access</div>
                    {/* WP1a-4b (OAQ-4) / GRP-03: the clearance a group grants,
                        was psql-only. WP-AC3b (Q-3): one checkbox chip per
                        visible level, in rank order — a SET, written by PUT
                        /api/groups/{id}/levels. Ticking B without A is valid
                        and draws no warning (Tery, 2026-11-04). The lowest
                        level is everyone's: shown ticked and fixed, never sent. */}
                    <fieldset
                      className="k-groups-field k-gap-grp-levels"
                      aria-label={w.grantTitle}
                      data-testid="group-level-chips"
                      // WP-UX2.1a (α): PUT /levels refuses system groups; the
                      // control follows the server.
                      disabled={busy || locked}
                      title={locked ? SYSTEM_GROUP_REASON : undefined}
                    >
                      <legend className="k-groups-field-label">{w.grantTitle}</legend>
                      <div className="k-groups-chips">
                        {shownLevels.map((rung) => {
                          const isFloor = rung.code === lowestCode;
                          const checked = isFloor || levelCodes.has(rung.code);
                          return (
                            <label
                              key={rung.code}
                              className={[
                                checked ? clearanceChipClass(rung.rank) : "k-chip is-off",
                                "k-gap-grp-level-chip",
                                isFloor ? "is-floor" : ""
                              ].filter(Boolean).join(" ")}
                              title={isFloor ? `Everyone has ${rung.display_label}.` : rung.description ?? undefined}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isFloor || busy || locked}
                                aria-label={rung.display_label}
                                onChange={() =>
                                  setLevelCodes((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(rung.code)) next.delete(rung.code);
                                    else next.add(rung.code);
                                    return next;
                                  })
                                }
                              />
                              {rung.display_label}
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                    {lowest && !lowest.hidden ? (
                      <p className="k-groups-hint" data-testid="lowest-level-note">
                        Everyone has {lowest.display_label}, so it is always ticked.
                      </p>
                    ) : null}
                    <p className="k-groups-hint" data-testid="clearance-explainer">
                      People in this role can read every level ticked here — a higher level does not include
                      the lower ones. A person can read every level given by any of their roles.
                    </p>
                    <p className="k-groups-hint">
                      To rename or hide a level, use{" "}
                      <a className="k-groups-link" href="#levels-card">{cap(w.sensLevels)}</a> at the top of this page.
                    </p>
                    {/* WP-UX4 (UX4-ε): the group's labels. "What can this group
                        see?" is levels PLUS labels, and the two halves used to
                        live on different screens. Sits beside the levels because
                        they answer the same question together.

                        WP-AC4b: editable chips for a compartments.manage holder.
                        A second write path to a security-sensitive relationship
                        is exactly what WP-UX2.1a-0 and WP-A1 both punished, so a
                        chip is NOT a new writer: it calls the C2 grant endpoints
                        (PUT/DELETE /api/compartments/{id}/groups/{gid}) directly,
                        at once, never through Save changes. Without the slug the
                        chips are read-only, with the link to the Labels screen,
                        and acceptance line 7 still asserts Save changes sends no
                        compartment write. */}
                    <div className="k-groups-compartments">
                      <span className="k-groups-field-label">Topics</span>
                      {canManageLabels ? (
                        <>
                          <div className="k-groups-chips" role="group" aria-label="Topics this role has">
                            {grantChoices.map((c) => {
                              const held = heldLabelIds.has(c.id);
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  className={held ? "k-chip k-chip-navy" : "k-chip k-chip-slate"}
                                  aria-pressed={held}
                                  title={c.key}
                                  disabled={busy || (!held && !c.active)}
                                  onClick={() => toggleLabelGrant(c, held)}
                                  style={{ cursor: "pointer" }}
                                >
                                  {held ? "✓ " : "+ "}{c.label}
                                </button>
                              );
                            })}
                            {grantChoices.length === 0 ? (
                              <span className="k-muted" style={{ fontSize: 11 }}>No topics yet.</span>
                            ) : null}
                          </div>
                          <span className="k-muted" style={{ fontSize: 11 }}>
                            Tick to give this role a topic, untick to take it away. Each change is saved at once and audited.
                          </span>
                        </>
                      ) : (
                        <>
                          <div className="k-groups-chips">
                            {selected.compartments?.length ? (
                              selected.compartments.map((c) => (
                                <span key={c.id} className="k-chip k-chip-navy" title={c.key}>
                                  {c.label}
                                </span>
                              ))
                            ) : (
                              <span className="k-muted" style={{ fontSize: 11 }}>
                                None — this role has no topics.
                              </span>
                            )}
                          </div>
                          <a
                            href="/admin/compartments"
                            className="k-groups-link"
                            title="Topics are given to roles by topic managers — one write path"
                          >
                            Edit in Topics →
                          </a>
                        </>
                      )}
                    </div>

                    {/* WP-AC4b (§4 step 13): default labels — pre-selected on the
                        upload picker for this group's members ("Upload as…").
                        An uploader is only ever offered the defaults they may
                        assign; the server leaves the rest out. */}
                    <div className="k-groups-compartments">
                      <span className="k-groups-field-label">Default topics</span>
                      <div className="k-groups-chips" role="group" aria-label="Default topics">
                        {defaultChoices.map((c) => {
                          const on = defaultDraft.has(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              className={on ? "k-chip k-chip-blue" : "k-chip k-chip-slate"}
                              aria-pressed={on}
                              title={c.key}
                              disabled={busy}
                              onClick={() => {
                                const next = new Set(defaultDraft);
                                if (on) next.delete(c.id); else next.add(c.id);
                                setDefaultDraft(next);
                              }}
                              style={{ cursor: "pointer" }}
                            >
                              {on ? "✓ " : "+ "}{c.label}
                            </button>
                          );
                        })}
                        {defaultChoices.length === 0 ? (
                          <span className="k-muted" style={{ fontSize: 11 }}>No topics to choose from.</span>
                        ) : null}
                      </div>
                      {profileFailed ? (
                        <span className="k-muted" style={{ fontSize: 11 }}>Couldn&apos;t load the default topics.</span>
                      ) : null}
                      <span className="k-muted" style={{ fontSize: 11 }}>
                        Pre-selected when someone in this role uploads.
                      </span>
                      <div>
                        <button
                          type="button"
                          className="k-btn k-btn-secondary k-btn-sm"
                          onClick={saveDefaultLabels}
                          disabled={busy || !defaultsDirty || profileFailed}
                        >
                          Save default topics
                        </button>
                      </div>
                    </div>
                  </div>
  
                  <div className="k-groups-rail-block">
                    <div className="k-groups-pane-title">
                      Who has this role{" "}
                      <span className="k-groups-count">
                        ({selectedCounts.deactivated
                          ? `${selectedCounts.active} active · ${selectedCounts.deactivated} deactivated`
                          : selectedCounts.active})
                      </span>
                    </div>
                    {isAllUsers ? (
                      <p className="k-muted">{EVERYONE_MEMBERS_REASON}</p>
                    ) : (
                      <>
                        <input
                          type="search"
                          className="k-input k-groups-search"
                          placeholder="Search members…"
                          aria-label="Search members"
                          value={memberQuery}
                          onChange={(e) => setMemberQuery(e.target.value)}
                        />
                        {/* GRP-06: the members themselves. Unticking is the remove
                            control; the row stays, marked, until Save — so what a
                            save will remove is visible, not inferred. */}
                        <div className="k-groups-members" data-testid="group-members">
                          {currentMemberRows.map((user) => {
                            const isMember = memberIds.has(user.id);
                            const wasMember = baselineMemberIds.has(user.id);
                            return renderMemberRow(user, {
                              isMember,
                              pending: isMember && !wasMember ? "adding" : !isMember && wasMember ? "removing" : null
                            });
                          })}
                          {!currentMemberRows.length ? (
                            <p className="k-muted k-groups-empty">
                              {memberQuery.trim() ? "No member matches." : "No members yet."}
                            </p>
                          ) : null}
                        </div>
                        {canWriteMembers ? (
                          <>
                            <h3 className="k-groups-subhead">Add members</h3>
                            <div className="k-groups-members" data-testid="group-add-members">
                              {addableRows.map((user) => renderMemberRow(user, { isMember: false, pending: null }))}
                              {!addableRows.length ? (
                                <p className="k-muted k-groups-empty">
                                  {memberQuery.trim() ? "No account matches." : "Every active account is already a member."}
                                </p>
                              ) : null}
                            </div>
                          </>
                        ) : null}
                        {/* WP-C5.1 (C5.1-β): agent members ride the SAME editor,
                            listed with user members and marked with the existing
                            chip idiom. Membership feeds compartment resolution
                            only — never permissions or ceilings. */}
                        {agentRows.length > 0 ? (
                          <>
                            <h3 className="k-groups-subhead">
                              Agent members{" "}
                              <span className="k-groups-count">({agentMemberIds.size})</span>
                            </h3>
                            <p className="k-muted" style={{ fontSize: 11, margin: "0 0 4px" }}>
                              Gives the agent this role&apos;s topics —
                              never permissions or levels.
                            </p>
                            {/* GRP-22: the reason the boxes are dead was a hover
                                tooltip only, with no way forward. No compartment
                                explanation here, deliberately (constraint 8). */}
                            {!canWriteAgentMembers ? (
                              <p className="k-groups-hint" data-testid="agent-system-group-note">
                                Agents can&apos;t join system roles — create a dedicated role for the agent.
                              </p>
                            ) : null}
                            <div className="k-groups-members">
                              {agentRows.map((agent) => (
                                <label key={agent.id} className="k-groups-member">
                                  <input
                                    type="checkbox"
                                    checked={agentMemberIds.has(agent.id)}
                                    // WP-UX2.1a-1 (α′): agent membership IS refused on
                                    // both system groups (WP-A1 δ), unlike user members.
                                    disabled={!canWriteAgentMembers}
                                    title={!canWriteAgentMembers
                                      ? "System roles can't hold agent members."
                                      : undefined}
                                    onChange={() =>
                                      setAgentMemberIds((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(agent.id)) next.delete(agent.id);
                                        else next.add(agent.id);
                                        return next;
                                      })
                                    }
                                  />
                                  <span className="k-groups-member-name">{agent.name}</span>
                                  <span className="k-chip k-chip-slate">agent</span>
                                  {/* WP-UX4 (UX4-δ): a disabled agent only reaches this
                                      list because it is ALREADY a member. Say so, rather
                                      than presenting it as an ordinary choice — and keep
                                      it checked and removable deliberately, never by the
                                      accident of not being drawn. */}
                                  {!agent.enabled ? (
                                    <span
                                      className="k-chip k-chip-amber"
                                      title="This agent is disabled. It is shown because it is already a member of this role — hiding it would let the next save remove it silently."
                                    >
                                      disabled
                                    </span>
                                  ) : null}
                                </label>
                              ))}
                            </div>
                          </>
                        ) : null}
                      </>
                    )}
                    {/* WP-UX8 (β): when nothing can be saved (All Users) the
                        reason is already stated just above, in the members
                        block, and on Save's tooltip; repeating it directly
                        beneath itself in the rail read as a glitch. */}
                    {/* GRP-15: was "...the permission cache invalidates
                        immediately" — developer jargon that never said who a
                        save reaches. When there is something to save, say what
                        it does to whom; otherwise one plain sentence. */}
                    {canSubmitAnything && savePreview ? (
                      <div className="k-gap-grp-preview" data-testid="save-preview" role="status">
                        <strong>If you save:</strong>
                        <ul>
                          {savePreview.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                        <p className="k-groups-hint">
                          Changes take effect immediately. A person keeps anything another of their roles also gives.
                        </p>
                      </div>
                    ) : canSubmitAnything ? (
                      <p className="k-groups-hint">
                        {locked
                          ? "Saving updates membership only; permissions and levels are fixed by seed."
                          : "Changes take effect for everyone in this role as soon as you save."}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** Two-letter avatar initials from a display name ("Jasmine Patel" → "JP"). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || name === "—") return "?";
  const first = parts[0].charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : "";
  return (first + last).toUpperCase();
}
