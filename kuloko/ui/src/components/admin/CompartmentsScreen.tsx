"use client";

/**
 * WP-C3 — Compartment management (create / relabel / deactivate) and
 * group-membership grant/revoke, mirroring the GroupsScreen admin idiom.
 * The server enforces compartments.manage on every call (403); this screen
 * existing behind a hidden nav item is convenience, never the control.
 * D4: this surface is only reachable by manage-holders, who legitimately
 * see all compartments (the C2-β manager branch) — no name reaches anyone
 * else because the API refuses them, not because the UI hides them.
 *
 * WP-AC4b: the screen says "Labels" (Q-9). A label is open (its name shown
 * to anyone who can label documents) or need-to-know (holders and label
 * managers only); both kinds gate documents identically. The `compartments`
 * table, route and slug names are unchanged (additive rule, Part 11 pin).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  Compartment,
  CompartmentDocument,
  GroupReach,
  LabelVisibility,
  ManagedCompartment,
  createCompartment,
  deactivateCompartment,
  getCompartmentDocuments,
  getCompartmentGroupCandidates,
  getCompartmentReach,
  getManagedCompartments,
  grantCompartmentGroup,
  reactivateCompartment,
  relabelCompartment,
  retagCompartmentDocuments,
  retireCompartment,
  revokeCompartmentGroup,
  setCompartmentVisibility
} from "@/lib/api/controlPlane";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { formatIdentity } from "@/lib/identity";
import { useTerms } from "@/lib/terms";

type GroupOption = { id: string; name: string };

// CMP-06: the server's own key rule (routers/compartments.py _KEY_RE),
// checked before submit so a typo is caught while it can still be fixed —
// no route changes a key afterwards.
const KEY_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** CMP-06: a key suggested from the display label ("IA Case Heron" -> "ia-case-heron"). */
export function suggestKey(label: string): string {
  return label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

function fmtDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

// CMP-03: "3 accounts · 1 agent" for a group's reach.
function reachSummary(r: GroupReach): string {
  if (r.everyone) return "every account";
  const parts = [`${r.users.length} account${r.users.length === 1 ? "" : "s"}`];
  if (r.agents.length) parts.push(`${r.agents.length} agent${r.agents.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

function reachNames(r: GroupReach): string[] {
  return [
    ...r.users.map((u) => formatIdentity(u.display_name, u.username)),
    ...r.agents.map((a) => `${a.name} (agent)`)
  ];
}

/** At most `max` names, then "and N more" — keeps a confirm dialog readable. */
function nameList(names: string[], max = 20): string {
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

// WP-C6 (C6-alpha): the three-state badge, computed identically everywhere
// it renders — active stays green, dormant amber (reversible), retired
// slate (terminal). Locked chip grammar: border + glyph + text.
function lifecycleChip(state: ManagedCompartment["state"]) {
  switch (state) {
    case "active": return { cls: "k-chip k-chip-green", label: "● active" };
    case "dormant": return { cls: "k-chip k-chip-amber", label: "◐ dormant" };
    case "retired": return { cls: "k-chip k-chip-slate", label: "■ retired" };
  }
}

// WP-AC4b: the label's kind. An older API sends no visibility; every label
// it knows is need-to-know (AC4a backfill), so that is the fallback.
function kindOf(c: { visibility?: LabelVisibility }): LabelVisibility {
  return c.visibility === "open" ? "open" : "need_to_know";
}
// Terminology ruling (2026-11-06): "open" reads Listed, "need-to-know" reads
// Unlisted. The API values do not change.
const KIND_NAME: Record<LabelVisibility, string> = { open: "Listed", need_to_know: "Unlisted" };
function kindChip(v: LabelVisibility) {
  return v === "open"
    ? { cls: "k-chip k-chip-blue", label: "Listed" }
    : { cls: "k-chip k-chip-navy", label: "Unlisted" };
}
// The plain consequence of each kind, shown wherever the kind is chosen.
const KIND_CONSEQUENCE =
  "Listed: everyone who can tag documents sees this name in the list and may file under it. " +
  "Unlisted: only the people who have it, and topic managers, know it exists.";

export function CompartmentsScreen() {
  const w = useTerms();
  const [compartments, setCompartments] = useState<ManagedCompartment[]>([]);
  const [groupOptions, setGroupOptions] = useState<GroupOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newLabel, setNewLabel] = useState("");
  // WP-AC4b: a new label is need-to-know unless the manager chooses open.
  const [newKind, setNewKind] = useState<LabelVisibility>("need_to_know");
  const [labelDraft, setLabelDraft] = useState("");
  const [grantGroupId, setGrantGroupId] = useState("");
  const [listQuery, setListQuery] = useState("");
  // CMP-06: the key follows the label until the manager edits it by hand.
  const [keyTouched, setKeyTouched] = useState(false);
  // CMP-09: retired compartments are terminal — folded away by default.
  const [showRetired, setShowRetired] = useState(false);
  // CMP-11: a failed group-candidates load is said, not swallowed.
  const [candidatesFailed, setCandidatesFailed] = useState(false);
  // CMP-03: who each member group reaches, keyed by group id.
  const [reach, setReach] = useState<Record<string, GroupReach> | null>(null);
  const [reachOpen, setReachOpen] = useState<string | null>(null);
  const [grantPreview, setGrantPreview] =
    useState<{ group: GroupOption; candidate: GroupReach } | null>(null);
  // CMP-08: the documents picked for a selective move.
  const [picked, setPicked] = useState<Set<string>>(new Set());

  // WP-C6 (C6-beta): reactivate is a two-step confirm — the dry run names
  // who regains access before anything changes.
  const [reactivatePreview, setReactivatePreview] =
    useState<{ groups: Array<{ id: string; name: string }> } | null>(null);

  // WP-C6 (C6-gamma): contents/retag/retire — the supported path that
  // replaces the raw-SQL restore checkpoint_wp_c3.sh used to need.
  const [contentsOpen, setContentsOpen] = useState(false);
  const [contents, setContents] = useState<CompartmentDocument[]>([]);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [retagTargets, setRetagTargets] = useState<Array<{ id: string; label: string }>>([]);
  const [retagTarget, setRetagTarget] = useState<string>("");

  const selected = useMemo(
    () => compartments.find((c) => c.id === selectedId) ?? null,
    [compartments, selectedId]
  );
  // CMP-01: what retire actually waits on — live documents, visible or not.
  // selected.document_count counts raw tag rows, including tags left behind
  // by purged documents, which the server clears on retire.
  const liveVisible = contents.filter((d) => !d.purged).length;
  const liveCount = liveVisible + hiddenCount;

  const load = useCallback(async () => {
    setError(null);
    try {
      let failed = false;
      const [compData, groupData] = await Promise.all([
        getManagedCompartments(),
        getCompartmentGroupCandidates().catch(() => {
          failed = true;
          return { groups: [] as GroupOption[] };
        })
      ]);
      setCompartments(compData.compartments);
      setGroupOptions(groupData.groups ?? []);
      setCandidatesFailed(failed);
      setSelectedId((prev) => prev ?? compData.compartments[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403
        ? "You do not have permission to manage topics."
        : "Failed to load topics.");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setLabelDraft(selected?.label ?? "");
    setGrantGroupId("");
    setGrantPreview(null);
  }, [selected]);

  // CMP-03: refresh reach whenever the selected compartment's record is
  // reloaded (after a grant or revoke too). Best effort: if it fails, the
  // rail falls back to group names only, as before.
  const selectedRecordId = selected?.id;
  useEffect(() => {
    if (!selectedRecordId) { setReach(null); return; }
    let live = true;
    getCompartmentReach(selectedRecordId)
      .then((res) => {
        if (!live) return;
        const map: Record<string, GroupReach> = {};
        for (const g of res?.groups ?? []) map[g.id] = g;
        setReach(res?.groups ? map : null);
      })
      .catch(() => { if (live) setReach(null); });
    return () => { live = false; };
  }, [selectedRecordId, selected]);

  // WP-C6: reset the lifecycle/contents UI only when the SELECTED ID
  // changes — not on every background reload of the same compartment
  // (load() gives `compartments` a fresh array reference each time, which
  // would otherwise wipe out an open contents view right after a retag).
  useEffect(() => {
    setReactivatePreview(null);
    setContentsOpen(false);
    setContents([]);
    setHiddenCount(0);
    setRetagTarget("");
    setPicked(new Set());
    setReachOpen(null);
    // CMP-11: a notice about the previous compartment ("… revoked") must
    // not sit above the next one and read as if it applied there.
    setNotice(null);
    setError(null);
  }, [selectedId]);

  async function runAction(action: () => Promise<unknown>, doneNotice: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await load();
      setNotice(doneNotice);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function onCreate(event: React.FormEvent) {
    event.preventDefault();
    const key = newKey.trim();
    const label = newLabel.trim();
    const kind = newKind;
    await runAction(async () => {
      const created = await createCompartment(key, label, kind);
      setNewKey("");
      setNewLabel("");
      setNewKind("need_to_know");
      setKeyTouched(false);
      setSelectedId(created.id);
    }, `Topic "${label}" created (${KIND_NAME[kind].toLowerCase()}). Audited.`);
  }

  async function onRelabel() {
    if (!selected) return;
    await runAction(
      () => relabelCompartment(selected.id, labelDraft.trim()),
      `Renamed to "${labelDraft.trim()}" — documents keep this topic. Audited.`
    );
  }

  // WP-AC4b: open <-> need-to-know. Changes who sees and may assign the
  // label's NAME, never who sees a document carrying it. Making a label open
  // names it to every labeller, so that direction asks first.
  async function onVisibility(next: LabelVisibility) {
    if (!selected || kindOf(selected) === next) return;
    if (next === "open" && !window.confirm(
      `Make "${selected.label}" listed? Everyone who can tag documents will see ` +
      "its name and may file under it. Who sees its documents does not change. Audited."
    )) return;
    await runAction(
      () => setCompartmentVisibility(selected.id, next),
      `"${selected.label}" is now ${KIND_NAME[next].toLowerCase()}. Audited.`
    );
  }

  async function onDeactivate() {
    if (!selected) return;
    if (!window.confirm(
      `Make "${selected.label}" dormant? Its ${selected.document_count} tagged ` +
      "document(s) go dark for everyone, it leaves the assign picker, and " +
      "no new re-uploads over those names will succeed until it is reactivated. " +
      "This is REVERSIBLE — Reactivate restores exactly the coverage it has now."
    )) return;
    await runAction(
      () => deactivateCompartment(selected.id),
      `"${selected.label}" is now dormant — documents carrying it stay hidden. Audited.`
    );
  }

  // WP-C6 (C6-beta): reactivate is a two-step confirm. First call previews
  // who regains access (no state change); the SAME action, called again,
  // commits once the manager has seen the list.
  async function onReactivate() {
    if (!selected) return;
    if (!reactivatePreview) {
      setBusy(true); setError(null); setNotice(null);
      try {
        const res = await reactivateCompartment(selected.id, false);
        setReactivatePreview({ groups: res.groups_regaining_access });
      } catch (err) {
        setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Request failed.");
      } finally {
        setBusy(false);
      }
      return;
    }
    await runAction(
      () => reactivateCompartment(selected.id, true),
      `"${selected.label}" reactivated — coverage live for ${reactivatePreview.groups.length} ` +
      "role(s) on their next query. Audited."
    );
    setReactivatePreview(null);
  }

  // WP-C6 (C6-gamma): the supported emptying path — view contents (a
  // manager sees names within their OWN clearance; anything above is a
  // count only, never a name), retag the visible set elsewhere or release
  // to uncompartmented, then retire once empty.
  async function loadContents() {
    if (!selected) return;
    setBusy(true); setError(null);
    try {
      const docsRes = await getCompartmentDocuments(selected.id);
      setContents(docsRes.documents);
      setHiddenCount(docsRes.hidden_count);
      setPicked(new Set());
      // CMP-02: retag targets come from the register this screen already
      // holds (active, not this one) — the same set the server's manager
      // branch of assignable_compartments allows. Fetching them from
      // GET /api/compartments needed documents.compartment as well, so a
      // manager holding only compartments.manage could never open Contents.
      setRetagTargets(
        compartments
          .filter((c) => c.state === "active" && c.id !== selected.id)
          .map((c) => ({ id: c.id, label: c.label }))
      );
      setContentsOpen(true);
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Failed to load contents.");
    } finally {
      setBusy(false);
    }
  }

  // CMP-08: `onlyPicked` moves just the ticked documents; otherwise every
  // visible one, as before. The server intersects the names with the
  // caller's visible set, so nothing above their clearance can be named.
  async function onRetag(onlyPicked = false) {
    if (!selected) return;
    // WP-AC4b: retag swaps THIS label for another on each document (its
    // other labels stay); release removes this label and adds none.
    const targetLabel = retagTarget
      ? `"${retagTargets.find((c) => c.id === retagTarget)?.label ?? "another topic"}"`
      : "no replacement label";
    const names = onlyPicked ? Array.from(picked) : undefined;
    if (onlyPicked && !names?.length) return;
    if (!window.confirm(
      (names
        ? `Move ${names.length} selected document(s) from "${selected.label}" to ${targetLabel}? `
        : `Move ${contents.length} visible document(s) from "${selected.label}" to ${targetLabel}? `) +
      "Audited per document."
    )) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const res = await retagCompartmentDocuments(selected.id, retagTarget || null, names);
      setNotice(`Retagged ${res.retagged.length} document(s) to ${targetLabel}` +
        (res.skipped_above_clearance ? ` (${res.skipped_above_clearance} ${w.aboveShort} untouched)` : "") +
        (res.skipped_purged ? ` (${res.skipped_purged} purged — their topics clear on retire)` : "") +
        ". Audited.");
      await loadContents();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Retag failed.");
    } finally {
      setBusy(false);
    }
  }

  async function onRetire() {
    if (!selected) return;
    if (!window.confirm(
      `Retire "${selected.label}" permanently? This is only possible while it holds ` +
      "no documents, and cannot be undone (no reactivate from retired)."
    )) return;
    await runAction(
      () => retireCompartment(selected.id),
      `"${selected.label}" retired — terminal, no longer a write target. Audited.`
    );
    setContentsOpen(false);
  }

  // CMP-03: Grant is two-step, like Reactivate. The first click fetches who
  // the group would bring in (no state change); Confirm grant commits.
  async function onGrant(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || !grantGroupId) return;
    const group = groupOptions.find((g) => g.id === grantGroupId) ?? { id: grantGroupId, name: "role" };
    if (!grantPreview || grantPreview.group.id !== grantGroupId) {
      setBusy(true); setError(null); setNotice(null);
      try {
        const res = await getCompartmentReach(selected.id, grantGroupId);
        if (!res?.candidate) throw new Error("no preview");
        setGrantPreview({ group, candidate: res.candidate });
      } catch (err) {
        setError(err instanceof ApiError ? String(err.detail ?? err.message) : "Could not preview this grant.");
      } finally {
        setBusy(false);
      }
      return;
    }
    await runAction(
      () => grantCompartmentGroup(selected.id, grantGroupId),
      `"${group.name}" now has this topic — coverage is live on their next query. Audited.`
    );
    setGrantPreview(null);
  }

  // CMP-03: principals already covered through a group that holds a grant.
  function coveredIds(exceptGroupId?: string): Set<string> {
    const ids = new Set<string>();
    if (!reach) return ids;
    for (const [gid, r] of Object.entries(reach)) {
      if (gid === exceptGroupId) continue;
      r.users.forEach((u) => ids.add(`u:${u.id}`));
      r.agents.forEach((a) => ids.add(`a:${a.id}`));
    }
    return ids;
  }

  async function onRevoke(group: GroupOption) {
    if (!selected) return;
    // CMP-10: a member of another group that also holds the grant keeps
    // coverage, so "its users lose coverage" was not always true. With
    // reach loaded, name who loses it and who keeps it.
    let lines = "";
    const r = reach?.[group.id];
    if (r && !r.everyone) {
      const others = coveredIds(group.id);
      const loses: string[] = [];
      const keeps: string[] = [];
      r.users.forEach((u) =>
        (others.has(`u:${u.id}`) ? keeps : loses).push(formatIdentity(u.display_name, u.username)));
      r.agents.forEach((a) =>
        (others.has(`a:${a.id}`) ? keeps : loses).push(`${a.name} (agent)`));
      lines =
        `\n\nLose coverage (${loses.length}): ${loses.length ? nameList(loses) : "nobody"}` +
        (keeps.length ? `\nKeep coverage through another of their roles (${keeps.length}): ${nameList(keeps)}` : "");
    }
    if (!window.confirm(
      `Take "${selected.label}" from "${group.name}"? People in "${group.name}" lose ` +
      "coverage on their next query unless another of their roles also has it." + lines
    )) return;
    await runAction(
      () => revokeCompartmentGroup(selected.id, group.id),
      `"${group.name}" no longer has it — coverage removed live. Audited.`
    );
  }

  const grantable = groupOptions.filter(
    (g) => !selected?.groups.some((sg) => sg.id === g.id)
  );

  // WP-UX8 (γ): display-only filter, grouped by lifecycle state.
  const shown = compartments.filter((c) => {
    const q = listQuery.trim().toLowerCase();
    return !q || c.label.toLowerCase().includes(q) || c.key.toLowerCase().includes(q);
  });
  const searching = listQuery.trim().length > 0;
  // CMP-06: inline key check, the same rule the server enforces.
  const keyValue = newKey.trim();
  const keyInvalid = keyValue.length > 0 && !KEY_RE.test(keyValue);
  const STATE_SECTIONS: Array<{ state: ManagedCompartment["state"]; heading: string }> = [
    { state: "active", heading: "Active" },
    { state: "dormant", heading: "Dormant" },
    { state: "retired", heading: "Retired" }
  ];

  function renderCard(comp: ManagedCompartment) {
    const isSelected = comp.id === selectedId;
    const chip = lifecycleChip(comp.state);
    const kind = kindChip(kindOf(comp));
    return (
      <button
        key={comp.id}
        type="button"
        className={isSelected ? "k-groups-card is-selected" : "k-groups-card"}
        aria-pressed={isSelected}
        onClick={() => setSelectedId(comp.id)}
        style={{ opacity: comp.active ? 1 : 0.7 }}
      >
        <span className="k-groups-card-body">
          <span className="k-groups-card-name">
            {comp.label} <span className={chip.cls} style={{ marginLeft: 4 }}>{chip.label}</span>
            <span className={kind.cls} style={{ marginLeft: 4 }}>{kind.label}</span>
          </span>
          <span className="k-groups-card-meta">
            {comp.key} · {comp.document_count} document(s) · {comp.groups.length} role(s)
          </span>
        </span>
      </button>
    );
  }

  // WP-UX8 (γ): the admin list/detail panes Groups uses (kuloko-admin-panes.css)
  // — list on the left, the selected compartment's header and actions across
  // the top, lifecycle work in the main pane, member groups in the rail.
  // Copy, confirmations and API calls are unchanged.
  return (
    <div className="container k-os-admin k-groups">
      <AdminPageHeader title="Topics" help="labels" error={error} notice={notice} />

      <div className="k-card">
        <div className="k-groups-frame">
          {/* ── List ── */}
          <aside className="k-groups-list" aria-label="Topics list">
            {/* CMP-05: the create form says what it is and labels its
                fields; CMP-06: the key is suggested from the label, checked
                against the server's rule, and marked permanent before
                anything is submitted. */}
            <form onSubmit={onCreate} className="k-groups-new k-cmp-new" aria-label="New topic">
              <span className="k-groups-pane-title">New topic</span>
              <label className="k-cmp-field">
                <span>Name</span>
                <input
                  className="k-input"
                  placeholder="e.g. IA Case Heron"
                  value={newLabel}
                  onChange={(e) => {
                    setNewLabel(e.target.value);
                    if (!keyTouched) setNewKey(suggestKey(e.target.value));
                  }}
                />
              </label>
              <label className="k-cmp-field">
                <span>Key <em className="k-cmp-hint">(cannot be changed later)</em></span>
                <input
                  className="k-input k-mono"
                  placeholder="e.g. ia-case-heron"
                  value={newKey}
                  aria-invalid={keyInvalid}
                  aria-describedby="k-cmp-key-rule"
                  onChange={(e) => { setKeyTouched(true); setNewKey(e.target.value); }}
                />
              </label>
              <p id="k-cmp-key-rule" className={keyInvalid ? "k-cmp-rule is-invalid" : "k-cmp-rule"}>
                Lowercase letters, digits and hyphens; starts and ends with a
                letter or digit; up to 64 characters. It appears in every audit
                entry for this topic.
              </p>
              {/* WP-AC4b: the topic's kind, unlisted (need-to-know) by default. */}
              <fieldset className="k-cmp-field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend style={{ padding: 0, marginBottom: 4 }}>Kind</legend>
                {(["need_to_know", "open"] as const).map((v) => (
                  <label key={v} className="k-choice">
                    <input
                      type="radio"
                      name="k-cmp-new-kind"
                      value={v}
                      checked={newKind === v}
                      onChange={() => setNewKind(v)}
                    />
                    {KIND_NAME[v]}
                  </label>
                ))}
              </fieldset>
              <p className="k-cmp-rule">{KIND_CONSEQUENCE}</p>
              <button
                className="k-btn k-btn-primary k-btn-sm"
                type="submit"
                disabled={busy || keyValue.length < 2 || keyInvalid || newLabel.trim().length < 1}
              >
                Create
              </button>
            </form>
            <div className="k-groups-list-head">
              <span className="k-groups-pane-title">
                All topics <span className="k-groups-count">({compartments.length})</span>
              </span>
            </div>
            <div className="k-groups-list-scroll">
              <input
                type="search"
                className="k-input k-groups-search"
                placeholder="Search topics…"
                aria-label="Search topics"
                value={listQuery}
                onChange={(e) => setListQuery(e.target.value)}
              />
              {STATE_SECTIONS.map(({ state, heading }) => {
                const rows = shown.filter((c) => c.state === state);
                if (!rows.length) return null;
                // CMP-09: counts per state; Retired folds away unless asked
                // for, searched for, or the selected one is retired.
                if (state === "retired") {
                  const open = showRetired || searching || selected?.state === "retired";
                  return (
                    <div key={state}>
                      <button
                        type="button"
                        className="k-groups-section k-cmp-section-toggle"
                        aria-expanded={open}
                        onClick={() => setShowRetired(!showRetired)}
                        disabled={searching || selected?.state === "retired"}
                      >
                        <span>{heading}</span>{" "}
                        <span className="k-groups-count">({rows.length})</span>{" "}
                        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
                      </button>
                      {open ? rows.map(renderCard) : null}
                    </div>
                  );
                }
                return (
                  <div key={state}>
                    <div className="k-groups-section">
                      <span>{heading}</span>{" "}
                      <span className="k-groups-count">({rows.length})</span>
                    </div>
                    {rows.map(renderCard)}
                  </div>
                );
              })}
              {compartments.length === 0 && !error ? (
                <p className="k-muted k-groups-empty">No topics yet — create the first above.</p>
              ) : null}
              {compartments.length > 0 && shown.length === 0 ? (
                <p className="k-muted k-groups-empty">No topic matches “{listQuery.trim()}”.</p>
              ) : null}
            </div>
          </aside>

          {/* ── Detail ── */}
          {!selected ? (
            <section className="k-groups-detail">
              <p className="k-muted k-groups-empty">Select a topic.</p>
            </section>
          ) : (
            <section className="k-groups-detail" aria-label={`${selected.label} settings`}>
              <header className="k-groups-detail-head">
                <div className="k-groups-detail-id">
                  <h2 className="k-groups-detail-name">{selected.label}</h2>
                  <div className="k-groups-detail-meta">
                    {selected.key} · {selected.document_count} document(s) ·{" "}
                    <span className={lifecycleChip(selected.state).cls}>
                      {lifecycleChip(selected.state).label}
                    </span>{" "}
                    <span className={kindChip(kindOf(selected)).cls}>
                      {kindChip(kindOf(selected)).label}
                    </span>
                  </div>
                  {/* CMP-07: its own history, from columns the API already
                      kept. (A link to its audit trail waits on the audit
                      target filter, AUD-05.) */}
                  <div className="k-groups-detail-meta k-cmp-history">
                    Created {fmtDate(selected.created_at)}
                    {selected.created_by_username
                      ? ` by ${formatIdentity(selected.created_by_display_name, selected.created_by_username)}`
                      : ""}
                    {selected.retired_at
                      ? ` · Retired ${fmtDate(selected.retired_at)}` +
                        (selected.retired_by_username
                          ? ` by ${formatIdentity(selected.retired_by_display_name, selected.retired_by_username)}`
                          : "")
                      : ""}
                  </div>
                </div>
                <div className="k-groups-detail-actions">
                  {selected.state !== "retired" ? (
                    <button className="k-btn k-btn-secondary k-btn-sm" type="button" onClick={loadContents} disabled={busy}>
                      Contents ({selected.document_count})
                    </button>
                  ) : null}
                  {selected.state === "dormant" ? (
                    <button className="k-btn k-btn-primary k-btn-sm" type="button" onClick={onReactivate} disabled={busy}>
                      {reactivatePreview ? "Confirm reactivate" : "Reactivate…"}
                    </button>
                  ) : null}
                  {selected.state === "active" ? (
                    <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={onDeactivate} disabled={busy}>
                      Make dormant
                    </button>
                  ) : null}
                </div>
              </header>

              <div className="k-groups-detail-body">
                {/* ── Main: label + lifecycle ── */}
                <div className="k-groups-perms">
                  {reactivatePreview ? (
                    <div className="k-panes-section">
                      <div className="k-card-sm" style={{ background: "var(--off-white)" }}>
                        <p style={{ margin: 0, fontSize: 13 }}>
                          Reactivating restores coverage for{" "}
                          <strong>{reactivatePreview.groups.length} role(s)</strong> that had it before:
                        </p>
                        {reactivatePreview.groups.length > 0 ? (
                          <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 12 }}>
                            {reactivatePreview.groups.map((g) => <li key={g.id}>{g.name}</li>)}
                          </ul>
                        ) : (
                          <p className="k-muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
                            No groups currently hold a grant — reactivating restores nothing until one is added.
                          </p>
                        )}
                        <button className="k-btn k-btn-sm" type="button"
                          onClick={() => setReactivatePreview(null)} disabled={busy}
                          style={{ marginTop: 6 }}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="k-panes-section">
                    <h3>Name</h3>
                    <div style={{ display: "flex", gap: 6, maxWidth: 460 }}>
                      <input
                        className="k-input"
                        aria-label="Name"
                        value={labelDraft}
                        onChange={(e) => setLabelDraft(e.target.value)}
                      />
                      <button
                        className="k-btn k-btn-primary k-btn-sm"
                        type="button"
                        onClick={onRelabel}
                        disabled={busy || labelDraft.trim().length < 1 || labelDraft.trim() === selected.label}
                      >
                        Rename
                      </button>
                    </div>
                    <p className="k-admin-note" style={{ marginTop: 6 }}>
                      Identity is the stable key — renaming changes the name
                      only; documents keep this topic. Dormant is reversible
                      (Reactivate); retired is terminal and only reachable once
                      no document carries the topic.
                    </p>
                  </div>

                  {/* WP-AC4b: open or need-to-know. Each change is its own
                      audited write (PUT /api/compartments/{id}/visibility). */}
                  <div className="k-panes-section">
                    <h3>Kind</h3>
                    <div role="radiogroup" aria-label="Kind" className="k-choice-row">
                      {(["need_to_know", "open"] as const).map((v) => (
                        <label key={v} className="k-choice">
                          <input
                            type="radio"
                            name={`k-cmp-kind-${selected.id}`}
                            value={v}
                            checked={kindOf(selected) === v}
                            disabled={busy || selected.state === "retired"}
                            onChange={() => onVisibility(v)}
                          />
                          {KIND_NAME[v]}
                        </label>
                      ))}
                    </div>
                    <p className="k-admin-note" style={{ marginTop: 6 }}>
                      {KIND_CONSEQUENCE} Either kind, a document carrying this
                      topic reaches only the people who have it.
                    </p>
                  </div>

                  {/* WP-C6 (C6-gamma): contents/retag/retire — the supported
                      path that replaces checkpoint_wp_c3.sh's raw SQL restore.
                      A manager sees names within their OWN clearance; anything
                      above is a count only, never a name (D4 extended to the
                      lifecycle surface). */}
                  {contentsOpen ? (
                    <div className="k-panes-section">
                      <h3>
                        Contents{" "}
                        <span className="k-muted" style={{ fontWeight: 400 }}>
                          ({contents.length} visible
                          {hiddenCount > 0 ? `, ${hiddenCount} ${w.aboveShort}` : ""})
                        </span>
                      </h3>
                      {contents.length === 0 ? (
                        <p className="k-muted" style={{ fontSize: 12 }}>
                          {hiddenCount > 0
                            ? `${w.nothingVisible} — retag/retire cannot act on the hidden document(s).`
                            : "Empty — this topic can be retired."}
                        </p>
                      ) : (
                        <ul className="k-panes-list" style={{ maxHeight: 220, overflowY: "auto", marginBottom: 8 }}>
                          {contents.map((doc) => (
                            <li key={doc.name}>
                              {doc.purged ? (
                                <span>{doc.name}</span>
                              ) : (
                                // CMP-08: tick documents to move only those.
                                <label className="k-cmp-pick">
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${doc.name}`}
                                    checked={picked.has(doc.name)}
                                    onChange={(e) => {
                                      const next = new Set(picked);
                                      if (e.target.checked) next.add(doc.name); else next.delete(doc.name);
                                      setPicked(next);
                                    }}
                                  />
                                  <span>{doc.name}</span>
                                </label>
                              )}
                              {doc.purged ? (
                                <span className="k-muted">(purged — its topic is cleared on retire)</span>
                              ) : (
                                <span className="k-muted">({doc.classification.display_label})</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {liveVisible > 0 ? (
                        <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
                          <select className="k-input" value={retagTarget}
                            aria-label="Retag to"
                            onChange={(e) => setRetagTarget(e.target.value)}>
                            <option value="">Remove this topic</option>
                            {retagTargets.map((c) => (
                              <option key={c.id} value={c.id}>{c.label}</option>
                            ))}
                          </select>
                          <button className="k-btn k-btn-sm" type="button" onClick={() => onRetag(true)}
                            disabled={busy || picked.size === 0}>
                            Retag selected ({picked.size})
                          </button>
                          <button className="k-btn k-btn-sm" type="button" onClick={() => onRetag(false)} disabled={busy}>
                            Retag visible document(s)
                          </button>
                        </div>
                      ) : null}
                      <div style={{ display: "flex", gap: 6 }}>
                        <button className="k-btn k-btn-sm" type="button"
                          onClick={() => setContentsOpen(false)} disabled={busy}>
                          Close
                        </button>
                        <button className="k-btn k-btn-danger k-btn-sm" type="button"
                          onClick={onRetire} disabled={busy || liveCount > 0}
                          title={liveCount > 0
                            ? "Retag or release every document first — retire refuses while any reference remains"
                            : "Terminal — no reactivate from retired"}>
                          Retire
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* ── Rail: holders (groups) ── */}
                <div className="k-groups-rail">
                  <div className="k-groups-rail-block">
                    <div className="k-groups-pane-title">
                      Roles with it <span className="k-groups-count">({selected.groups.length})</span>
                    </div>
                    <p className="k-admin-note">
                      People get a topic through their roles; changes are live on the next query.
                    </p>
                    {selected.groups.length === 0 ? (
                      <p className="k-muted" style={{ margin: 0 }}>No role has this topic.</p>
                    ) : (
                      <ul className="k-panes-list k-cmp-groups">
                        {selected.groups.map((group) => {
                          const r = reach?.[group.id];
                          const open = reachOpen === group.id;
                          return (
                            <li key={group.id} className="k-cmp-group">
                              <div className="k-cmp-group-row">
                                <span>{group.name}</span>
                                <button className="k-btn k-btn-danger k-btn-sm" type="button" onClick={() => onRevoke(group)} disabled={busy}>
                                  Remove
                                </button>
                              </div>
                              {/* CMP-07: when and by whom the grant was made. */}
                              {group.granted_at ? (
                                <span className="k-cmp-granted">
                                  granted {fmtDate(group.granted_at)}
                                  {group.granted_by_username
                                    ? ` by ${formatIdentity(group.granted_by_display_name, group.granted_by_username)}`
                                    : ""}
                                </span>
                              ) : null}
                              {/* CMP-03: how many principals this grant reaches, expandable to names. */}
                              {r ? (
                                r.everyone ? (
                                  <span className="k-cmp-granted">{reachSummary(r)}</span>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="k-admin-linkbtn k-cmp-reach-toggle"
                                      aria-expanded={open}
                                      onClick={() => setReachOpen(open ? null : group.id)}
                                    >
                                      {reachSummary(r)}
                                    </button>
                                    {open ? (
                                      <ul className="k-cmp-reach-names" aria-label={`Members of ${group.name}`}>
                                        {reachNames(r).length
                                          ? reachNames(r).map((n, i) => <li key={`${i}:${n}`}>{n}</li>)
                                          : <li className="k-muted">No active members.</li>}
                                      </ul>
                                    ) : null}
                                  </>
                                )
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {selected.active ? (
                      <>
                        <form onSubmit={onGrant} style={{ display: "flex", gap: 6, marginTop: 4 }}>
                          <select
                            className="k-input"
                            aria-label="Give it to a role"
                            value={grantGroupId}
                            onChange={(e) => { setGrantGroupId(e.target.value); setGrantPreview(null); }}
                          >
                            <option value="">Give it to a role…</option>
                            {grantable.map((g) => (
                              <option key={g.id} value={g.id}>{g.name}</option>
                            ))}
                          </select>
                          <button className="k-btn k-btn-primary k-btn-sm" type="submit" disabled={busy || !grantGroupId}>
                            {grantPreview ? "Confirm" : "Give…"}
                          </button>
                        </form>
                        {/* CMP-11: an empty picker because the list failed to
                            load says so, rather than looking like "no groups". */}
                        {candidatesFailed ? (
                          <p className="k-cmp-rule is-invalid">
                            Couldn&apos;t load roles.{" "}
                            <button type="button" className="k-admin-linkbtn" onClick={() => load()}>
                              Refresh
                            </button>
                          </p>
                        ) : null}
                        {/* CMP-03: the grant preview — who this group brings in. */}
                        {grantPreview ? (
                          <div className="k-card-sm k-cmp-preview" role="status">
                            {(() => {
                              const c = grantPreview.candidate;
                              const already = coveredIds();
                              const names = [
                                ...c.users.map((u) => ({
                                  key: `u:${u.id}`, label: formatIdentity(u.display_name, u.username)
                                })),
                                ...c.agents.map((a) => ({ key: `a:${a.id}`, label: `${a.name} (agent)` }))
                              ];
                              return (
                                <>
                                  <p style={{ margin: 0, fontSize: 13 }}>
                                    Giving it to <strong>{grantPreview.group.name}</strong> gives this
                                    topic to <strong>{reachSummary(c)}</strong> on their next query
                                    {names.length ? ":" : "."}
                                  </p>
                                  {names.length ? (
                                    <ul className="k-cmp-reach-names">
                                      {names.map((n) => (
                                        <li key={n.key}>
                                          {n.label}
                                          {already.has(n.key) ? (
                                            <span className="k-muted"> (already covered through another of their roles)</span>
                                          ) : null}
                                        </li>
                                      ))}
                                    </ul>
                                  ) : null}
                                  <button className="k-btn k-btn-sm" type="button"
                                    onClick={() => setGrantPreview(null)} disabled={busy}
                                    style={{ marginTop: 6 }}>
                                    Cancel
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="k-muted" style={{ fontSize: 12, margin: 0 }}>
                        {selected.state === "retired" ? "Retired" : "Dormant"} topics
                        can&apos;t be given to more roles; existing holders may still be revoked.
                      </p>
                    )}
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
