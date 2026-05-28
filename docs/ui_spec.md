# UI & Layout Hardening Specification

This document details the visual guidelines, responsiveness rules, layout styling, and modal interactions built into the Evidence Vault dashboard.

---

## 1. Responsive Layout Strategy

To adapt smoothly inside Reddit's iframe container, the layout uses flexboxes, css grids, and media queries:
* **Adaptive Grid Layout**: Metric cards are structured inside a dynamic grid:
  ```css
  .metrics-grid {
    display: grid;
    grid-template-columns: repeat(1, minmax(0, 1fr));
    gap: 1rem;
  }
  @media (min-width: 768px) {
    .metrics-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  ```
  This stacks metrics vertically on mobile viewports and places them side-by-side on desktop.
* **Scroll-Free Table Container**: The table is wrapped in a horizontal scroll container (`overflow-x: auto`) to prevent pushing the parent iframe boundaries on screens down to 320px.

---

## 2. Design System: Glassmorphism

The dashboard applies a premium glassmorphic visual style:
* **Modals Backdrop Filter**: Uses thin semi-transparent panels with backdrop blurs:
  ```css
  .modal-overlay {
    background-color: rgba(15, 23, 42, 0.4);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .modal-content {
    background: rgba(255, 255, 255, 0.95);
    border: 1px solid rgba(226, 232, 240, 0.8);
    box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1);
  }
  ```
* **Interactive Elements**: UI pills utilize soft pastel fills (e.g. Teal, Indigo, Amber, Rose) with high contrast text for clear, readable scanning of toxicity, PII, and action statuses.

---

## 3. Modal Interactions
* **Dismiss Controls**: All 7 administrative modals (Purge, Config, Details, etc.) contain clear closing triggers:
  1. An explicit **"X" close button** in the top right corner.
  2. A **Cancel button** at the bottom.
  3. Clicking on the blurred background overlay outside the modal content dismisses the overlay instantly.
* **Scroll Lock**: The body scroll is locked (`overflow: hidden` applied to the document body) when a modal is active to prevent double scrollbars.