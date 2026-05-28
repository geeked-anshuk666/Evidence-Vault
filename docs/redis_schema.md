# Redis Schema & Memory Allocation Spec

This document details the structures, keys, fields, and memory budget allocations inside the Devvit Redis partition.

---

## 1. Schema Design

### 1.1 Volatile Layer (Minified Ingestion Cache)
* **Key Format**: `buffer:comment:${comment_id}`
* **Type**: String
* **Value Fields Mapping**:
  ```json
  {
    "id": "t1_commentid",
    "text": "Raw unredacted comment content",
    "author": "username_string",
    "created_at": 1782349123000,
    "toxicity": false,
    "pii": false
  }
  ```
* **TTL Strategy**: 172,800 seconds (Strict 48-hour expiration via `redis.expire`).

### 1.2 Permanent Layer (Evidence Vault Records)
* **Key Format**: `vault:records:${subreddit}`
* **Type**: Sorted Set (ZSet)
* **Score**: Unix timestamp of the moderation action (enables sorted retrieval).
* **Value**: Serialized JSON holding critical event details:
  ```json
  {
    "id": "t1_commentid",
    "author": "target_user",
    "moderator": "moderator_username",
    "action": "comment_removed",
    "details": "Nuked thread for toxicity",
    "timestamp": 1782349500000,
    "originalText": "Offensive content...",
    "toxicity": true,
    "pii": false
  }
  ```

### 1.3 Permanent Layer (User Hash Indexes for GDPR Purges)
* **Key Format**: `vault:user:${username}`
* **Type**: Sorted Set (ZSet)
* **Score**: Unix timestamp.
* **Value**: Serialized JSON record matching the ZSet structure in `vault:records`.
* **Purpose**: Allows instantaneous lookup and purge of all evidence records associated with a specific user to satisfy GDPR "Right to be Forgotten" requests.

---

## 2. Memory Budget & Storage Performance

* **Max Allocation Limit**: 500MB per subreddit installation.
* **Average Cached Entry Size**: ~250 bytes (due to payload minification).
* **Max Ingestion Capacity**: Up to **2,000,000 active entries** inside the 48-hour rolling window before memory eviction risks, easily covering high-throughput default subreddits.
* **Metadata Performance**: Pagination is implemented using `redis.zRange` with rank indices, providing $O(\log(N) + M)$ complexity where $N$ is total records and $M$ is the page size (typically 10-25 items). This avoids reading the entire database for dashboard loads.