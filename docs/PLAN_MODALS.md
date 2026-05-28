# Administrative Modal System Specification

This document details the completed visual structure, style guides, and interaction rules for the 7 dashboard modals in the Evidence Vault.

---

## 🛡️ Modals Registry

1. **Detail Inspector Modal** (`#modalDetails`)
   - **Purpose**: Displays full, unredacted comment content, screening flags, moderator notes, and timestamps.
   - **Layout**: High-density typography block, side-by-side badge columns, and copy-to-clipboard actions.

2. **GDPR User Purge Modal** (`#modalPurgeUser`)
   - **Purpose**: Triggers the Right to be Forgotten deletion pipeline.
   - **Layout**: Input form field for username, destructive action warning, and high-visibility red "Purge" button.

3. **System Configuration Modal** (`#modalConfig`)
   - **Purpose**: Toggles toxicity levels, PII scanning thresholds, and notification webhooks.
   - **Layout**: Two-column flex layout with switches and value sliders.

4. **Export Data Modal** (`#modalExport`)
   - **Purpose**: Initiates CSV/JSON exports of vault logs for admin reporting.
   - **Layout**: Date range selectors and download options.

5. **Security Authentication Modal** (`#modalAuth`)
   - **Purpose**: Re-authenticates moderators for high-risk operations (e.g. Purging).
   - **Layout**: Status indicator and confirmation buttons.

6. **Error Notification Modal** (`#modalError`)
   - **Purpose**: Communicates API failures, validation errors, or cache misses.
   - **Layout**: Clean alert banner with fallback suggestions.

7. **Success Feedback Modal** (`#modalSuccess`)
   - **Purpose**: Confirms completion of actions (e.g., successful user purge, configuration saves).
   - **Layout**: Soft checkmark animation and auto-dismiss.

---

## 🎨 Visual Implementation Standards

* **Glassmorphic Overlay**: All modals overlay the screen with `.modal-overlay { background: rgba(15, 23, 42, 0.4); backdrop-filter: blur(12px); }`.
* **Close Triggers**: Backdrops are clickable to dismiss, and every modal includes an upper right "X" button (`&times;`) and a "Cancel" button at the bottom.
* **Scroll-Locking**: Active modals apply class `.modal-open` to the document body to freeze underlying scrolling and avoid rendering double scrollbars.
