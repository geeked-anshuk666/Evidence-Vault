# Changelog

All notable changes to the **Evidence Vault** project will be documented in this file. This project adheres to Semantic Versioning (SemVer).

---

## [0.0.3] - 2026-05-28
### Added
- Created the zero-flicker Server-Side Rendering (SSR) bootstrapper to inject initial records into the viewport layout at load time.
- Integrated cursor-based sorted set indexing using Redis `zCard` and rank queries for O(1) performance.
- Hardened responsive layout rules for 320px screens, preventing horizontal scroll overflows.
- Designed 7 glassmorphic administrative modals (Config, Details, GDPR user purge, etc.) with backdrop-blur overlays and click-to-dismiss handlers.
- Synchronized Vite compilation script with Hono backend string interpolation handlers.

## [0.0.2] - 2026-05-27
### Added
- Added continuous event ingestion triggers for comment/post creation, edits, and deletions.
- Built-in regex scanners for PII detection (emails, phones) and Toxicity flagging.
- Integrated moderator context menu actions (`Mop comments`, `Mop post comments`) to remove threads and promote records to the permanent vault.

## [0.0.1] - 2026-05-26
### Added
- Initialized Devvit app template with Hono router backend.
- Structured Redis keying namespaces (`buffer:`, `vault:records:`, `vault:user:`).
- Outlined documentation architecture and compliance blueprints.