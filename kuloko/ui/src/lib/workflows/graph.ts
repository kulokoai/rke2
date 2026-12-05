/**
 * WP-W1 — the workflow definition graph model (authoring only).
 *
 * This module is the single source of truth for the palette (the twelve
 * node types in the wireframe's three groups, screen 6) and for the pure
 * graph operations the canvas uses. Everything here is serialisable state
 * — no execution semantics of any kind live in the UI (W1-α); the saved
 * {nodes, edges} JSON is exactly what POST/PUT /api/workflows persists
 * and what a future engine would consume.
 */

export type WfGroup = "Triggers" | "AI Actions" | "Control";

export type WfNodeType =
  | "manual" | "schedule" | "new_document" | "webhook"
  | "rag_query" | "classify" | "extract_fields" | "generate_draft"
  | "human_checkpoint" | "condition" | "send_notification" | "route_to_user";

export interface WfNode {
  id: string;
  type: WfNodeType;
  label: string;
  x: number;
  y: number;
  // Per-node config. W1-γ: scoped types may carry classification_code and
  // label_ids (WP-AC4a: a list); the SERVER validates both on save (C2-β assignable set,
  // ladder ≤ author clearance) and snapshots labels [{id,key,label}].
  config: Record<string, unknown>;
}

export interface WfEdge {
  from: string;
  to: string;
  // A labelled edge is a branch path (Condition branches, checkpoint
  // routes) — rendered dashed gold per the mockup's legend.
  label?: string;
}

export interface WfDefinition {
  nodes: WfNode[];
  edges: WfEdge[];
}

export interface NodeSpec {
  type: WfNodeType;
  group: WfGroup;
  icon: string;
  title: string;
  // WFL-06: one plain-language line shown under the palette entry.
  description: string;
}

/** The twelve palette entries — groups and order verbatim from the
 * wireframe (§4 of the kickoff). The server refuses any type outside
 * this set, so palette and persistence cannot drift. */
export const NODE_CATALOG: NodeSpec[] = [
  { type: "manual", group: "Triggers", icon: "⚡", title: "Manual",
    description: "Starts when someone runs it by hand" },
  { type: "schedule", group: "Triggers", icon: "🕐", title: "Schedule",
    description: "Starts at set times, e.g. every morning" },
  { type: "new_document", group: "Triggers", icon: "📄", title: "New Document",
    description: "Starts when a matching document is added" },
  { type: "webhook", group: "Triggers", icon: "🔗", title: "Webhook",
    description: "Starts when another system sends a signal" },
  { type: "rag_query", group: "AI Actions", icon: "🔍", title: "RAG Query",
    description: "Searches your documents and answers a question" },
  { type: "classify", group: "AI Actions", icon: "🏷️", title: "Classify",
    description: "Sorts the item into one of your categories" },
  { type: "extract_fields", group: "AI Actions", icon: "📊", title: "Extract Fields",
    description: "Pulls named details (date, officer…) out of the text" },
  { type: "generate_draft", group: "AI Actions", icon: "✍️", title: "Generate Draft",
    description: "Writes a draft, e.g. a summary memo" },
  { type: "human_checkpoint", group: "Control", icon: "✅", title: "Human Checkpoint",
    description: "Waits for a person to review and approve" },
  { type: "condition", group: "Control", icon: "↔️", title: "Condition",
    description: "Sends the work down one path or another" },
  { type: "send_notification", group: "Control", icon: "🔔", title: "Send Notification",
    description: "Tells someone that something happened" },
  { type: "route_to_user", group: "Control", icon: "👤", title: "Route to User",
    description: "Hands the item to a person to deal with" },
];

export const WF_GROUPS: WfGroup[] = ["Triggers", "AI Actions", "Control"];

// WFL-06: a caption per palette group — what the group is FOR.
export const WF_GROUP_CAPTIONS: Record<WfGroup, string> = {
  Triggers: "Triggers start a workflow. Every workflow needs one.",
  "AI Actions": "AI steps do the work on the documents.",
  Control: "Control steps decide the path, or bring in a person.",
};

/** Trigger types start a workflow and take no input — hence no left handle
 * on their cards, and (WFL-17) no edge may end on one. */
export const TRIGGER_TYPES: ReadonlySet<WfNodeType> = new Set([
  "manual", "schedule", "new_document", "webhook",
]);

export const specFor = (type: WfNodeType): NodeSpec =>
  NODE_CATALOG.find((s) => s.type === type)!;

/** W1-γ: the node types whose configs carry data-scoping context
 * (classification + compartment) — mirrors the server's SCOPED_NODE_TYPES. */
export const SCOPED_TYPES: ReadonlySet<WfNodeType> = new Set([
  "rag_query", "classify", "send_notification", "route_to_user",
]);

// Node ids only need uniqueness within one definition; a counter scanned
// from existing ids survives load/edit cycles without collisions.
export function nextNodeId(nodes: WfNode[]): string {
  let max = 0;
  for (const n of nodes) {
    const m = n.id.match(/^n(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `n${max + 1}`;
}

export function addNode(
  def: WfDefinition, type: WfNodeType, x: number, y: number
): { def: WfDefinition; id: string } {
  const id = nextNodeId(def.nodes);
  const node: WfNode = { id, type, label: specFor(type).title, x, y, config: {} };
  return { def: { nodes: [...def.nodes, node], edges: def.edges }, id };
}

/** Connect two nodes. Refuses self-edges and duplicates (same from→to);
 * parallel branches are distinguished by edge label, not duplication.
 * WFL-17: also refuses an edge INTO a trigger — triggers have no input. */
export function connect(def: WfDefinition, from: string, to: string): WfDefinition {
  if (from === to) return def;
  if (def.edges.some((e) => e.from === from && e.to === to)) return def;
  const target = def.nodes.find((n) => n.id === to);
  if (!def.nodes.some((n) => n.id === from) || !target) {
    return def;
  }
  if (TRIGGER_TYPES.has(target.type)) return def;
  return { nodes: def.nodes, edges: [...def.edges, { from, to }] };
}

/** WFL-10: the steps that come before `id` (every node with a path to it). */
export function ancestorsOf(def: WfDefinition, id: string): WfNode[] {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of def.edges) {
      if (e.to === cur && !seen.has(e.from)) {
        seen.add(e.from);
        stack.push(e.from);
      }
    }
  }
  seen.delete(id);
  return def.nodes.filter((n) => seen.has(n.id));
}

/** WFL-17: non-blocking shape warnings shown next to Save. Nothing runs
 * yet, so these are advice — the server still accepts any valid structure. */
export function shapeWarnings(def: WfDefinition): string[] {
  if (def.nodes.length === 0) return [];
  const out: string[] = [];
  if (!def.nodes.some((n) => TRIGGER_TYPES.has(n.type))) {
    out.push("No trigger — add one so the workflow knows when to start");
  }
  if (def.nodes.length > 1) {
    const touched = new Set(def.edges.flatMap((e) => [e.from, e.to]));
    const loose = def.nodes.filter((n) => !touched.has(n.id)).length;
    if (loose) out.push(`${loose} step${loose === 1 ? "" : "s"} not connected`);
  }
  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  if (def.edges.some((e) => {
    const t = byId.get(e.to);
    return t ? TRIGGER_TYPES.has(t.type) : false;
  })) {
    out.push("An arrow ends on a trigger — triggers can't take input");
  }
  if (hasCycle(def)) out.push("Loop detected — a step leads back to itself");
  return out;
}

function hasCycle(def: WfDefinition): boolean {
  const state = new Map<string, 1 | 2>(); // 1 = on the stack, 2 = done
  const next = (id: string) => def.edges.filter((e) => e.from === id).map((e) => e.to);
  const visit = (id: string): boolean => {
    state.set(id, 1);
    for (const to of next(id)) {
      const s = state.get(to);
      if (s === 1) return true;
      if (s === undefined && visit(to)) return true;
    }
    state.set(id, 2);
    return false;
  };
  return def.nodes.some((n) => !state.has(n.id) && visit(n.id));
}

/** Remove a node and every edge touching it. */
export function removeNode(def: WfDefinition, id: string): WfDefinition {
  return {
    nodes: def.nodes.filter((n) => n.id !== id),
    edges: def.edges.filter((e) => e.from !== id && e.to !== id),
  };
}

export function removeEdge(def: WfDefinition, from: string, to: string): WfDefinition {
  return {
    nodes: def.nodes,
    edges: def.edges.filter((e) => !(e.from === from && e.to === to)),
  };
}

export function updateNode(
  def: WfDefinition, id: string, patch: Partial<Pick<WfNode, "label" | "x" | "y">> & {
    config?: Record<string, unknown>;
  }
): WfDefinition {
  return {
    nodes: def.nodes.map((n) =>
      n.id === id
        ? { ...n, ...patch, config: patch.config ?? n.config }
        : n
    ),
    edges: def.edges,
  };
}

export function setEdgeLabel(
  def: WfDefinition, from: string, to: string, label: string
): WfDefinition {
  return {
    nodes: def.nodes,
    edges: def.edges.map((e) =>
      e.from === from && e.to === to
        ? (label ? { ...e, label } : { from: e.from, to: e.to })
        : e
    ),
  };
}

export const emptyDefinition = (): WfDefinition => ({ nodes: [], edges: [] });

/** Round-trip helper: what Save sends is what load restores. */
export const serialize = (def: WfDefinition): string => JSON.stringify(def);
export const deserialize = (raw: string): WfDefinition => {
  const d = JSON.parse(raw);
  return { nodes: d.nodes ?? [], edges: d.edges ?? [] };
};
