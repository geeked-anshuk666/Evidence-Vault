# Security Compliance & PII Anonymization

This manual details how the application maintains compliance with data privacy regulations (GDPR/CCPA) and Reddit Developer policies.

---

## 1. Data Minimization & Volatile Buffer Hygiene
* **Principle**: No user data is stored permanently unless it has been flagged during a moderator action (e.g., thread nuke or post mop) as evidence.
* **Mechanism**: All comments and posts processed by the ingestion engine are stored inside the Redis volatile buffer namespace (`buffer:comment:${id}`) with a strict **48-hour Time-to-Live (TTL)**. 
* **Eviction**: Once 48 hours elapse, Redis automatically drops the key. Unpromoted data is completely unrecoverable, ensuring user privacy.

## 2. GDPR/CCPA "Right to be Forgotten" Purge System
* **Principle**: Users must have the ability to request complete erasure of their data.
* **Mechanism**: 
  - A user-purge action is accessible in the dashboard sidebar.
  - By entering a username, the system triggers the purge routine:
    1. Looks up the sorted set index `vault:user:${username}`.
    2. Deletes every matching record from the global `vault:records:${subreddit}` index.
    3. Deletes the `vault:user:${username}` index entirely.
  - The deletion process is atomic, synchronous, and irreversible.

## 3. Moderator Access Gating
* **Principle**: Non-moderators must never access the dashboard or its APIs.
* **Mechanism**: 
  - Subreddit context check: Hono route request context verifies the user identity.
  - The API verifies moderator permissions using Devvit's native context before rendering the custom post viewport or responding to `/api/records` queries.
  - Returns `403 Forbidden` for unauthorized calls.