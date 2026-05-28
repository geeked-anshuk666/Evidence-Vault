# Testing Strategy & Integration Test Matrix

This document outlines the validation procedures, testing frameworks, and verification protocols for the Evidence Vault.

---

## 1. Local Mock Testing
We utilize the `@devvit/test` harness to simulate the Reddit API execution context, mock Reddit Redis stores, and mock post submission events:
```typescript
import { Devvit } from '@devvit/public-api';
import { handleNuke } from '../core/nuke';
import { api } from '../routes/api';
```
The test suite validates:
1. **Triggers Ingestion**: Verifies that submitting or editing comments correctly formats the minified payload and writes it to Redis with the 48h TTL flag.
2. **Promotion Execution**: Simulates moderator context menu mops, checking if the record gets correctly promoted from volatile buffer keys to permanent sorted sets.
3. **GDPR Erasure Triggers**: Validates that triggering a user purge erases records from both indices.

---

## 2. Manual Verification Checklist (Release Stages)

### Stage 1: UI Responsive and Fit Tests
* Verify that layout behaves properly on mobile (`320px` width) up to desktop resolutions.
* Confirm that no horizontal page-level scrollbars are triggered inside the Reddit post iframe.

### Stage 2: Pagination Boundaries
* Load the dashboard with more than 25 records.
* Scroll to the bottom and ensure the next page loads seamlessly via the cursor-based API.
* Verify that loading states display and disappear correctly.

### Stage 3: Permission Gating Checks
* Log in as a standard member (non-moderator) and attempt to access the dashboard.
* Verify that a permission restriction banner is displayed and access is blocked.