# Knowledge Repo

This repository captures architecture and operational knowledge for the `ragtiny` Node-RED flow defined in `flows.json`.

It is intended to make upgrades and feature work predictable by documenting:

- What the current system does
- How data moves through each flow
- What external API contracts are assumed
- Where failures happen and how to recover
- What to build next and in what order

## Quick Start

1. Read `architecture/system-overview.md`.
2. Read all flow docs in `flows/`.
3. Validate assumptions against `contracts/`.
4. Use `operations/runbook.md` when testing changes.
5. Pull next item from `roadmap/extension-backlog.md`.

## Source of Truth

- Runtime behavior source: `flows.json`
- This knowledge repo: curated engineering interpretation of `flows.json`

When behavior changes in `flows.json`, update this repo in the same change set.
