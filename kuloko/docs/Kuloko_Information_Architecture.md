# Kuloko — Information Architecture

**Status:** **PROPOSED** — Mub's direction, 2026-08-27. Companion to `docs/Kuloko_Design_Direction.md`
(UX6-α) and read alongside `docs/WP-UX6_DesignBaseline_Kickoff.md`.
**Purpose:** decide what belongs where, and why, so screens stop being placed by the order they were built.

---

## 1. Where this comes from

The navigation grew one item per work package. Nothing decided that Audit Log and Prompt Library are
different *kinds* of thing, so they sit at identical weight. This document states the structure once, so
future screens have somewhere to go rather than joining the end of a list.

## 2. Current state — a flat list of ten

```
Chat  ·  Prompt Library  ·  Agent Studio  ·  Workflow Builder  ·  Data Ingestion
User Management  ·  Groups & Permissions  ·  Compartments  ·  Model Catalog  ·  Audit Log
```

Plus a **CHATS** panel occupying roughly 40% of the sidebar's vertical space, usually empty.

*(The nav definition's location needs confirming — likely `AppSidebarShell.tsx`, where UX5-γ's banner
mounts at line 121. `grep` for the labels returns the screens that render them, not the nav itself.)*

## 3. Three problems

**No hierarchy.** A daily tool and a quarterly compliance surface have the same visual weight. A new user
cannot tell which items are theirs.

**Related things are split.** Compartments are granted **to groups** — two halves of one access model on
two screens. Answering *"what can this group see?"* means visiting both, and the answer is only complete if
you know to. This is the same seam that produced hand-check finding **F1** (the screen shows membership
while the guards count capability) and drove **UX4-ε** (surfacing a group's compartments read-only).

**Engineer names, and misplaced content.** *Data Ingestion* names the pipeline, not the user's task — they
are managing documents. And **the document register lives inside it**, so the place you *find* documents is
named after the act of *loading* them.

## 4. Proposed structure — three tiers

| Tier | Items |
|---|---|
| **Work** | Chat · Prompts · **Documents** *(register first; upload within it)* |
| **Build** | Agent Studio · Workflow Builder |
| **Administer** | Users · **Groups & Access** *(permissions and compartments together)* · Models · Policies · Audit Log |

**`Policies` is listed because `policies.manage` is a seeded slug.** Whether it corresponds to a built
screen is an open question (`WP-UX4` §8.6 asked it; the answer is not recorded). If nothing exists, it
should not appear — a nav item for an unbuilt screen is a different kind of lie.

## 5. The organising principle — the nav mirrors the permission model

This is what makes the structure more than tidying, and it should survive any later revision.

| Tier | Slug family |
|---|---|
| Work | `query.*`, `prompt.*`, `source.*` |
| Build | `agent.*` |
| Administer | `*.manage`, `audit.view`, `documents.govern`, `documents.purge`, `documents.legalhold`, `compartments.manage` |

**A tier renders only when the user holds something in it.** So:

- **Alba** (query, upload, view) sees **Work**.
- **Cassie** (adds `agent.create`, `agent.deploy`) sees **Work** and **Build**.
- **admin** sees all three.
- A **records officer** holding `documents.legalhold` and `documents.govern` sees Work and a *partial*
  Administer — which is exactly the delegation C6 designed and `WP-UX4` finally made grantable.

The navigation becomes self-explaining rather than a list with holes in it. It also means a user is never
shown a heading they cannot act under, which is the same discipline as UX5-γ's banner being gated on
`groups.manage`.

## 6. Naming

| Today | Proposed | Why |
|---|---|---|
| Data Ingestion | **Documents** | names the object, not the pipeline; the register is the primary content |
| Groups & Permissions | **Groups & Access** | it will hold compartments too, which are access, not permissions |
| Model Catalog | **Models** | the tier supplies the context |
| User Management | **Users** | same |
| Prompt Library | **Prompts** | same |

**Not renamed:** Chat, Agent Studio, Workflow Builder, Audit Log. *Audit Log* is a term of art in this
domain and should stay exactly as it is.

## 7. What moves, and when

**This is a migration, not a switch.** Three distinct sizes of change:

| Change | Size | When |
|---|---|---|
| Regroup and rename the nav; gate tiers on capability | **small — one component** | **WP-UX6 (decision η)** |
| Merge Compartments into Groups & Access | **medium — content moves between screens** | its own migration WP |
| Promote the document register above upload within Documents | **medium** | its own migration WP |
| Resolve the CHATS panel | **small, but needs a decision** | §8 |

**UX6 changes the nav only.** Moving content between screens is deferred deliberately: UX6-ε's whole point
is one reference screen plus a checklist, and a nav regroup that also relocates two screens is how a
narrow WP becomes a rewrite.

## 8. Open questions

**Is Chat the primary surface, or is the document register?** The CHATS panel assumes chat. For a records
product, the register may be the more natural home screen — the thing an officer opens to find something,
rather than to ask something. **Mub's call**, and it changes what the sidebar spends 40% of its height on.

**Does `policies.manage` have a screen?** If not, the slug is grantable (since `WP-UX4`) but leads nowhere.
Either build it, hide it, or record it — silence is the worst option.

**Where does a records officer land?** They hold `documents.govern`, `documents.legalhold`, and possibly
`documents.purge` — Work plus part of Administer. Their daily surface is arguably the register with
governance columns, not Chat. Worth designing for explicitly, since C6 made them a first-class role.

---

## Appendix — decision η, to be added to `WP-UX6_DesignBaseline_Kickoff.md` §3

**UX6-η — regroup and rename the navigation per `docs/Kuloko_Information_Architecture.md`. NAV ONLY.
(RECOMMENDED.)**

The sidebar becomes three tiers — **Work · Build · Administer** — with the renames in IA §6, and
**each tier renders only when the user holds a slug within it** (IA §5). That makes the navigation mirror
the permission model, so a user is never shown a heading they cannot act under — the same discipline as
UX5-γ's banner being gated on `groups.manage`.

**Content does not move in this WP.** Compartments stays its own screen; the document register stays where
it is; `Documents` is a rename, not a restructure. Those are per-screen migrations under UX6-ε, and folding
them in is how this WP stops being narrow.

**Do not add a nav item for a screen that does not exist.** `Policies` appears in the IA because
`policies.manage` is seeded; if no screen backs it, **omit it and report** (IA §8).

*Acceptance additions:* the three tiers render in order; a user holding no slug in a tier does **not** see
that tier's heading — assert with Alba (Work only) and Cassie (Work + Build); every renamed item routes to
the same screen as before; and no nav item exists without a route behind it.
