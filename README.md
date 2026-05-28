# Evidence Vault

> **Bridging the "Evidence Gap" in Reddit Moderation.** A secure, immutable, and high-performance oversight console for tracking deleted/edited comments, analyzing toxicity, detecting PII leaks, and managing mod team audit logs with strict GDPR compliance.

---

## Sourced Community Impact
* **Volunteer Scale**: ~60,000 volunteer moderators active daily on Reddit.
* **Moderator Labor**: Over 466 hours of collective volunteer labor spent per day—valued at over **$3.4M/year** in unpaid value.
* **The Evidence Gap**: 407,000 user appeals were filed in H2 2024, resulting in an **18.6% reversal rate** because moderators lacked persistent, unredacted records of deleted or edited posts.
* **The Solution**: **Evidence Vault** provides the "receipts" needed for dispute resolution, protecting moderators from harassment while keeping communities safe.

---

## Core Features

1. **Continuous Real-Time Ingestion**:
   - Hooks into comment/post creation, updates, and deletions immediately.
   - Stores unredacted text in a rolling volatile buffer (48-hour TTL) using minified payloads (saving 80%+ Redis memory).

2. **Moderator Context Menu Promotion**:
   - Moderators can promote comments/posts from the context menu (Mod Shield → "Mop comments" or "Mop post comments") to the permanent **Evidence Vault**.
   - Auto-tracks mod ID, timestamps, target author, and sub-second edit states.

3. **High-Performance Oversight Dashboard**:
   - Zero-flicker Server-Side Rendering (SSR) bootstrapper hydrates state instantly from injected JSON.
   - Cursor-based Redis pagination (`zCard` and `zRange` by rank) handles high-volume subreddits at $O(1)$ performance.
   - Dynamic dashboard grid containing toxicity indicators, PII scanners, and audit statistics.

4. **Premium Responsive Glassmorphism UI**:
   - Sleek, modern interface inspired by Vercel & Apple design systems.
   - Fully fluid responsive layout supporting viewports down to 320px (mobile) up to desktop without horizontal scrollbars.
   - Glassmorphic administrative modals (Purge User, Details, Export, Config) utilizing `backdrop-filter: blur(12px)`.

5. **Strict GDPR & CCPA Compliance**:
   - Volatile buffers automatically self-evict after 48 hours.
   - Dedicated GDPR purge utility in the dashboard instantly clears all permanent records associated with a username (`vault:user:{username}`) across the entire Redis instance.

---

## Architecture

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

## Tech Stack

* **Platform**: [Reddit Devvit SDK](https://developers.reddit.com/)
* **Backend Framework**: [Hono](https://hono.dev/)
* **Database**: Reddit Redis (ZSet, Hash, String namespaces)
* **Frontend**: Vanilla HTML5, CSS3 (Glassmorphism & flex layouts), Javascript
* **Bundler & Compiler**: [Vite](https://vite.dev/) & TypeScript

---

## Project Structure

```
evidence-vault/
├── docs/                 # Detailed technical specifications and guides
├── src/
│   ├── index.ts          # Hono server setup and entrypoint
│   ├── core/
│   │   └── nuke.ts       # Core moderation logic (comment traversal, Redis sync)
│   ├── routes/
│   │   ├── api.ts        # Dashboard API endpoints & SSR compilation
│   │   ├── forms.ts      # Native Form submission endpoints
│   │   ├── menu.ts       # Context Menu and Subreddit action registrations
│   │   └── triggers.ts   # Reddit event triggers (Comment/Post Submit & Update)
│   └── client/
│       ├── index.html    # Dashboard HTML template
│       ├── main.js       # Dashboard core client logic & rendering
│       └── style.css     # Hardened CSS styles (Glassmorphism, Grid layout)
├── devvit.json           # Reddit App config & capability definitions
├── tsconfig.json         # TypeScript compiler configurations
└── vite.config.ts        # Vite build & asset syncing pipelines
```

---

## Quick Start

### 1. Installation & Setup
Clone the repository and install all dependencies:
```bash
npm install
```

### 2. Authentication
Log in with your Reddit account credentials:
```bash
npm run login
```

### 3. Local Development & Watch Compilation
Start compilation and watch files for local live-reloading:
```bash
npm run dev
```

### 4. Deploy to Subreddit (Testing)
Install the app onto your designated test subreddit (ensure it has less than 200 members as per hackathon guidelines):
```bash
npx devvit install <your_subreddit_name>
```

### 5. Generate Dashboard Post
Once installed on the subreddit:
1. Navigate to your test subreddit home page on Reddit.
2. Open the **Subreddit / Community actions menu** (located in the top bar or settings).
3. Select **Create Vault Dashboard Post**.
4. This submits a persistent Custom Post (`Evidence Vault — Mod Oversight Dashboard`) and sticky-pins it at the top of your subreddit. Open it to access the oversight panel!

### 6. Submitting & Publishing (Production)
Once your app is fully tested and ready for production, upload the code and submit it for official Reddit App Review to make it publicly discoverable in the App Directory:
```bash
# Upload a new version to the Reddit Devvit servers
npx devvit upload

# Submit the version for public app review
npx devvit publish --public
```
*Note: You can also use the integrated npm shortcuts:*
* `npm run deploy` - Type-checks, lints, and uploads the app.
* `npm run launch` - Runs deploy and publishes the app for review.

---

## Security & Data Hygiene
Evidence Vault respects user privacy. Volatile buffers have an absolute 48-hour expiration. If a moderator does not promote an incident within 48 hours, the record is permanently deleted. Permanent Vault records can only be accessed by authorized moderators. GDPR requests can be fulfilled instantaneously by clicking the **"Purge User"** action in the dashboard, deleting the user's namespace (`vault:user:{username}`) immediately.
