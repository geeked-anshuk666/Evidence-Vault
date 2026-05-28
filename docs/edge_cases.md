# Defensive Logic & Race Conditions Blueprint

This document tracks all defensive programming mechanisms built to handle network failures, cache misses, and rapid-deletion race conditions.

---

## 1. Sub-Second Deletion (Cache Ingestion Race)
* **Problem**: A bad actor posts an offensive comment and deletes it immediately (e.g., within 500ms) before the asynchronous `onCommentSubmit` trigger finishes execution.
* **Defense**: The volatile buffer capture is hooked directly into the platform ingestion point. If a moderator triggers a thread mop, and a comment has already been deleted before trigger ingestion completes, the mop handler reads from the volatile cache. If the cache is empty (cache miss), it polls the Reddit API. If the API returns `[deleted]`, the UI gracefully displays a warning to the moderator that the evidence window was missed.

## 2. API Pagination Boundary Conditions
* **Problem**: End-users scrolling to the bottom of the log table could trigger empty API responses, visual loops, or repeated requests.
* **Defense**: The dashboard client tracks state indicators (`_allRecordsCache` and `_nextCursor`). If a paginated request returns fewer records than the page limit (e.g., 25), the client marks the loading process as complete and detaches scroll listeners, stopping redundant API requests.

## 3. GDPR Purge Key Consistency
* **Problem**: Purging a user's records from `vault:user:${username}` leaves references or orphan data inside the main subreddit index (`vault:records:${subreddit}`).
* **Defense**: The GDPR Purge transaction operates in a two-stage sweep:
  1. Retrieves all comment IDs associated with the target username from the user index.
  2. Iterates over the retrieved set and matches the comment IDs against the subreddit index, deleting them in a single batch transaction. This ensures zero data residual leaks.