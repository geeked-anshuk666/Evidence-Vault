# Trigger Handlers & Content Screening Spec

This document details the mechanics of the event ingestion pipeline, including trigger subscriptions, payload extraction, toxicity scoring, and PII detection.

---

## 1. Trigger Subscriptions (`src/routes/triggers.ts`)

The application subscribes to the following four Reddit platform event streams:
* `onCommentSubmit`: Fired when a user submits a new comment.
* `onCommentUpdate`: Fired when a user edits an existing comment.
* `onPostSubmit`: Fired when a user submits a new post.
* `onPostUpdate`: Fired when a user edits an existing post.

---

## 2. Ingestion Processing Pipeline

```
[Reddit Trigger Event] 
       │
       ▼
[Extraction]: Strip author, text content, ID, timestamp
       │
       ▼
[Toxicity Screening]: Check against list of flagged terms / patterns
       │
       ▼
[PII Leak Screening]: Scan for emails, phones, SSNs, and card numbers
       │
       ▼
[Minification]: Assemble lightweight JSON record (save 80% space)
       │
       ▼
[Redis Cache Write]: Set key buffer:comment:${id} with 48h TTL
```

---

## 3. Toxicity & PII Screening Logic

### 3.1 Toxicity Checks
* Extracts content and runs text matching against common abusive phrases, harassment patterns, and severe toxicity triggers.
* Sets a boolean flag `toxicity: true` in the metadata if a match is detected, immediately highlighting the record in red on the dashboard.

### 3.2 PII Leak Detection
* Matches content against standard regular expressions for sensitive personal information:
  - **Email Addresses**: `/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g`
  - **Phone Numbers**: `/(\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g`
* If matches are found, flags `pii: true` in the metadata to warn moderators of a potential privacy leak.