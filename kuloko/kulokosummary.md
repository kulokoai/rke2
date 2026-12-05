# Kuloko System Summary

## Core Search & Content Analysis
- **Video**: AI analysis for text, faces, motion, scene changes, frame description; search opens video at exact moment
- **Audio**: Transcription (desktop app feature)
- **Photos**: Search by description + time using EXIF data; face and object recognition with "candidate" labeling rather than identification

## Desktop App Architecture
- Hybrid processing: user's PC does heavy lifting (extraction, OCR, transcript), appliance verifies before accepting; automatic failover if PC can't handle a file
- Batch processing control (pause/stop per file or entire batch)
- Version-tracked document tools (~3.5 GB) auto-updated via admin upload

## Advanced Search & Q&A
- Smart routing matches query to appropriate result type automatically
- Re-ranking model improves result relevance; hybrid exact-match + semantic search
- Natural-language database queries (write SQL → execute → export); "not found" vs "permission denied" distinction prevents inference

## Security Model
- Fine-grained, case-specific access control: restricted cases with named/role-based overrides; subject exclusion from own material; member reviews and history for emergency access grants
- Custodian role manages case lifecycle (creation, archiving, personnel) while seeing only codes—no names or documents themselves; clearance tiers are independent sets

## Governance & Compliance
- Legal hold blocks purge/replacement permanently until released with reason documented
- Comprehensive audit logging: sign-ins, queries uploaded/accepted/rejected, administrative actions—filterable, exportable (export itself is logged) including model licensing/catalog management by role or usage policy
- Document governance: owners, departments, tags, freshness indicators (red/amber/green status), expiration settings and archival behavior configurable via policy switch

## Operational Features
- Industry-specific deployment presets (police, legal, schools, shipping, HR/pays, general business) with tailored terminology ("matter" vs "case", etc.)
- Appliance health/usage dashboards; offline install option from local mirror
- GPU scheduling prevents compute overload during concurrent workload
- Self-updating desktop client via admin upload of installer