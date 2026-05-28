# Detailed Architecture Specification

This document maps out the end-to-end operational flows, pipeline boundaries, and structural interaction paths between the Reddit platform engine, Hono webhook API router, and the Reddit Redis data layer.

---

## 1. System Interaction Map

```mermaid
graph TD
    %% Event Ingestion
    A[Reddit Core Engine] -->|onCommentSubmit / onPostSubmit| B(Triggers Gateway: triggers.ts)
    A -->|onCommentUpdate / onPostUpdate| B
    B -->|Filter & Extract Minified Content| C[Redis Volatile Buffer <br/> TTL: 48h]

    %% Moderator Context Actions
    D[Moderator Action] -->|Context Menu: Mop Comments| E(Menu Router: menu.ts)
    E -->|Create Custom Form| F[Native Reddit UI Form]
    F -->|Submit Details| G(Forms Router: forms.ts)
    G -->|Promote Record| H[Redis Permanent Vault <br/> keys: vault:user:username]
    G -->|Index Record| I[Redis Vault Timeline <br/> keys: vault:records:subreddit]

    %% Dashboard Hydration
    J[Moderator Views Custom Post] -->|GET /api/dashboard| K(API Router: api.ts)
    K -->|Query O1 Metadata| I
    K -->|Zero-Flicker Injection| L[Dashboard HTML Document]
    L -->|Client-Side Hydration| M[Interactive UI Console]
    M -->|Paginated Scroll: GET /api/records| K
```

---

## 2. Layer Boundaries & Responsibilities

### 2.1 Event Ingestion Layer (`src/routes/triggers.ts`)
* **Role**: High-throughput pipeline gateway.
* **Flow**:
  1. Catch Reddit post and comment triggers asynchronously.
  2. Perform basic safety screenings (toxicity check, PII checks).
  3. Construct a minified payload containing only critical metadata: text content, author, created time, toxicity, and PII status.
  4. Write to the volatile Redis buffer namespace (`buffer:comment:${id}`) with a hard 48-hour expiration timeline.

### 2.2 Orchestration Core (`src/core/nuke.ts`)
* **Role**: Bulk comment removal and evidence promotion coordinator.
* **Flow**:
  1. Recursively traverse comment trees using Reddit's API.
  2. Extract unredacted content for deleted comments from the volatile Redis buffer.
  3. Validate moderator credentials.
  4. Promote the comments to the permanent `vault:user:${username}` namespace and log the moderation action details (mod ID, timestamp, deletion reason).

### 2.3 Dashboard Viewport (`src/routes/api.ts` & `src/client/`)
* **Role**: Premium oversight console for audits.
* **Flow**:
  1. The server loads records from the sorted set using cursor-based offsets for $O(1)$ scaling.
  2. Injects the initial batch of records directly into the page window (`globalThis.initialRecords`) during server-side compilation, achieving zero-flicker instantaneous loading.
  3. Client-side script (`main.js`) handles responsive card layouts, pagination scrolling, and launches glassmorphism modals for detail inspects and user purges.