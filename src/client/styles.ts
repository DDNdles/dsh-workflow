export const ZCODE_CSS = `
/* DSH defines --dsw-alias-* on body / body[data-ds-dark-theme], not :root; scoping
   --dwf-* tokens onto plugin roots ensures Light & Dark theme inheritance works. */
.dwf,
.dwf-turncard-list,
.dwf-input-dock,
.dwf-approval,
.dwf-run-detail,
.dwf-tl-wrap,
.dwf-spine-wrap,
.dwf-artifacts-sec {
  --dwf-bg: var(--dsw-alias-bg-base, #141416);
  --dwf-panel: var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-1, #19191d));
  --dwf-card-bg: var(--dsw-alias-bg-layer-1, #19191d);
  --dwf-surface: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2, #242429));
  --dwf-pill-bg: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2, #26262b));
  --dwf-pill-hover: var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-hover, #2f2f36));
  --dwf-surface-hover: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
  --dwf-border: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  --dwf-border-subtle: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.14));
  --dwf-text: var(--dsw-alias-label-primary, #f4f4f5);
  --dwf-text-subtle: var(--dsw-alias-label-secondary, #a1a1aa);
  --dwf-text-subtlest: var(--dsw-alias-label-tertiary, #71717a);
  --dwf-success: var(--dsw-alias-state-success-primary, #30a46c);
  --dwf-warning: var(--dsw-alias-state-warn-primary, #f59e0b);
  --dwf-danger: var(--dsw-alias-state-error-primary, #ef4444);
  --dwf-accent: var(--dsw-alias-state-business-primary, #4d6bfe);
  --dwf-avatar-ring: var(--dwf-card-bg);
}

.dwf-num {
  font-variant-numeric: tabular-nums;
}

.dwf-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.dwf-sr-anchor {
  display: none;
}

@keyframes dwf-arrive {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes dwf-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes dwf-pulse-halo {
  0%, 100% {
    transform: scale(1);
    opacity: 0.45;
  }
  50% {
    transform: scale(1.75);
    opacity: 0.1;
  }
}

@keyframes dwf-whale-breathe {
  0%, 100% {
    opacity: 0.92;
    transform: scale(1);
  }
  50% {
    opacity: 1;
    transform: scale(1.06);
  }
}

.dwf-arrive {
  animation: dwf-arrive 160ms ease-out;
}

.dwf-spin {
  animation: dwf-spin 1.1s linear infinite;
}

.dwf-whale-running {
  animation: dwf-whale-breathe 2.1s ease-in-out infinite;
}

.dwf-whale-pending {
  opacity: 0.48;
}

.dwf-whale-failed {
  opacity: 0.85;
  filter: saturate(0.75);
}

.dwf-lane-glyph-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--dwf-text-subtle);
}

.dwf-pill-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dwf-mark-warn {
  color: var(--dwf-warning);
}

.dwf-mark-danger {
  color: var(--dwf-danger);
}

.dwf-mark-muted {
  color: var(--dwf-text-subtlest);
}

/* ============================================================
   Pills & Roster Components (Screenshot 1 & 2)
   ============================================================ */

/* Keep plain .dwf-pill as compact metadata badge; apply row-pill chrome only to sized actor pills. */
.dwf-pill.dwf-pill-md,
.dwf-pill.dwf-pill-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: 9999px;
  background: var(--dwf-pill-bg);
  color: var(--dwf-text);
  text-align: left;
  font: inherit;
  cursor: default;
  transition: background-color 140ms ease, border-color 140ms ease;
  box-sizing: border-box;
  --dwf-avatar-ring: var(--dwf-pill-bg);
}

.dwf-pill.dwf-pill-md {
  height: 32px;
  padding: 0 10px 0 8px;
  font-size: 12.5px;
}

.dwf-pill.dwf-pill-row {
  height: 30px;
  padding: 0 10px 0 8px;
  font-size: 12.5px;
}

.dwf-pill.dwf-pill-openable {
  cursor: pointer;
}

.dwf-pill.dwf-pill-openable:hover {
  background: var(--dwf-pill-hover);
  border-color: var(--dwf-border);
  --dwf-avatar-ring: var(--dwf-pill-hover);
}

.dwf-pill.dwf-pill-selected {
  border-color: var(--dwf-accent);
  background: color-mix(in srgb, var(--dwf-accent) 14%, transparent);
}

.dwf-pill-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 450;
  color: var(--dwf-text);
}

.dwf-pill-meta {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--dwf-text-subtlest);
}

.dwf-pill-tail {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin-left: auto;
}

.dwf-pill-go {
  display: none;
  color: var(--dwf-text-subtle);
}

.dwf-pill-openable:hover .dwf-pill-mark-slot {
  display: none;
}

.dwf-pill-openable:hover .dwf-pill-go {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dwf-roster-meter {
  display: inline-flex;
  height: 4px;
  border-radius: 9999px;
  overflow: hidden;
  background: color-mix(in srgb, var(--dwf-text) 10%, transparent);
  flex-shrink: 0;
}

.dwf-meter-seg {
  display: block;
  height: 100%;
}

.dwf-meter-done {
  background: var(--dwf-success);
}

.dwf-meter-running {
  background: var(--dwf-warning);
}

.dwf-meter-failed {
  background: var(--dwf-danger);
}

.dwf-meter-pending {
  background: var(--dwf-text-subtlest);
  opacity: 0.45;
}

.dwf-more-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  border: 1px dashed var(--dwf-border);
  border-radius: 9999px;
  background: transparent;
  color: var(--dwf-text-subtle);
  font: inherit;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
  box-sizing: border-box;
  --dwf-avatar-ring: var(--dwf-card-bg);
}

.dwf-more-row:hover {
  background: var(--dwf-surface-hover);
  color: var(--dwf-text);
}

.dwf-more-deck {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.dwf-more-deck-item {
  display: inline-flex;
}

.dwf-more-deck-item + .dwf-more-deck-item {
  margin-left: -6px;
}

.dwf-more-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.dwf-more-failed {
  font-size: 11px;
  color: var(--dwf-danger);
  flex-shrink: 0;
}

.dwf-more-chev {
  color: var(--dwf-text-subtlest);
  transition: transform 150ms ease;
}

.dwf-more-chev.is-open {
  transform: rotate(180deg);
}

.dwf-roll {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--dwf-border-subtle);
  background: color-mix(in srgb, var(--dwf-text) 3%, transparent);
}

.dwf-roll-group-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--dwf-text-subtlest);
}

.dwf-roll-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 6px;
}

.dwf-roll-unlisted {
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

/* ============================================================
   Horizontal Timeline (Screenshot 2)
   ============================================================ */

.dwf-tl-wrap {
  position: relative;
  width: 100%;
  min-width: 0;
}

.dwf-tl-viewport {
  position: relative;
  width: 100%;
  overflow: hidden;
}

.dwf-tl-scroller {
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 4px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--dwf-text-subtlest) 45%, transparent) transparent;
}

.dwf-tl-scroller::-webkit-scrollbar {
  height: 5px;
}

.dwf-tl-scroller::-webkit-scrollbar-track {
  background: transparent;
}

.dwf-tl-scroller::-webkit-scrollbar-thumb {
  border-radius: 9999px;
  background: color-mix(in srgb, var(--dwf-text-subtlest) 38%, transparent);
}

.dwf-tl-scroller:hover::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--dwf-text-subtlest) 62%, transparent);
}

.dwf-tl-canvas {
  position: relative;
  min-height: 54px;
}

.dwf-tl-svg {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  overflow: visible;
  z-index: 1;
}

.dwf-tl-rail {
  fill: none;
  stroke-width: 1.5;
  stroke-linecap: round;
}

.dwf-tl-rail.is-faint {
  stroke: var(--dwf-border);
}

.dwf-card {
  --dwf-card-bg: var(--dsw-alias-bg-layer-1, #19191d);
}

.dwf-detail {
  padding: 0 !important;
}

.dwf-detail > .dwf-card,
.dwf-detail > .dwf-message {
  margin: 12px 16px;
}

.dwf-run-horizontal-tl {
  --dwf-card-bg: var(--dwf-bg);
}

.dwf-tl-rail.is-strong {
  stroke: color-mix(in srgb, var(--dwf-text-subtle) 55%, transparent);
}

.dwf-tl-rail.is-march {
  stroke-width: 2;
}

.dwf-tl-leader {
  fill: none;
  stroke: var(--dwf-border);
  stroke-width: 1.25;
}

.dwf-tl-arc {
  fill: none;
  stroke-width: 1.4;
  color: var(--dwf-border);
}

.dwf-tl-arc.is-faint {
  stroke: var(--dwf-border);
}

.dwf-tl-arc.is-strong {
  stroke: color-mix(in srgb, var(--dwf-text-subtle) 60%, transparent);
  color: color-mix(in srgb, var(--dwf-text-subtle) 60%, transparent);
}

.dwf-tl-arc.is-march {
  stroke: var(--dwf-warning);
  color: var(--dwf-warning);
}

.dwf-tl-fill-line {
  stroke: var(--dwf-success);
  stroke-width: 1.5;
  opacity: 0.7;
}

.dwf-tl-fill-tag {
  position: absolute;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 7px;
  border-radius: 9999px;
  border: 1px solid rgba(48, 164, 108, 0.4);
  background: var(--dwf-card-bg);
  color: var(--dwf-success);
  font-size: 11px;
  cursor: pointer;
}

.dwf-tl-head {
  position: absolute;
  z-index: 3;
  display: flex;
  align-items: center;
  pointer-events: auto;
}

.dwf-tl-head.is-ghost {
  opacity: 0.55;
}

.dwf-tl-head-btn {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
}

button.dwf-tl-head-btn {
  cursor: pointer;
}

.dwf-tl-head-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 0 7px 0 9px;
  background: var(--dwf-card-bg);
  line-height: 20px;
}

.dwf-tl-lamp {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.dwf-tl-lamp-svg,
.dwf-status-dot-svg {
  display: block;
  overflow: visible;
}

.dwf-tl-lamp-core-svg {
  fill: var(--dwf-card-bg);
  stroke: var(--dwf-text-subtlest);
  stroke-width: 1.5;
}

.dwf-tl-lamp.is-done .dwf-tl-lamp-core-svg,
.dwf-status-dot.is-done .dwf-tl-lamp-core-svg {
  fill: var(--dwf-success);
  stroke: none;
}

.dwf-tl-lamp.is-running .dwf-tl-lamp-core-svg,
.dwf-status-dot.is-running .dwf-tl-lamp-core-svg {
  fill: var(--dwf-warning);
  stroke: none;
}

.dwf-tl-lamp.is-failed .dwf-tl-lamp-core-svg,
.dwf-status-dot.is-failed .dwf-tl-lamp-core-svg {
  fill: var(--dwf-danger);
  stroke: none;
}

.dwf-tl-lamp.is-done .dwf-tl-lamp-ring-svg,
.dwf-status-dot.is-done .dwf-tl-lamp-ring-svg {
  fill: var(--dwf-success);
  fill-opacity: 0.16;
}

.dwf-tl-lamp.is-failed .dwf-tl-lamp-ring-svg,
.dwf-status-dot.is-failed .dwf-tl-lamp-ring-svg {
  fill: var(--dwf-danger);
  fill-opacity: 0.2;
}

.dwf-tl-lamp-halo-svg {
  fill: var(--dwf-warning);
  transform-box: fill-box;
  transform-origin: center;
  animation: dwf-pulse-halo 1.6s ease-in-out infinite;
}

.dwf-tl-lamp-hole-svg {
  fill: none;
  stroke: var(--dwf-warning);
  stroke-width: 1.35;
}

.dwf-tl-head-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dwf-text);
}

.dwf-tl-head-rounds,
.dwf-tl-head-frac {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-tl-columns {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  gap: 24px;
}

.dwf-tl-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dwf-tl-col-roll {
  margin-top: 2px;
}

.dwf-tl-hole-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 8px;
  border: 1px dashed rgba(245, 158, 11, 0.5);
  background: rgba(245, 158, 11, 0.08);
  color: var(--dwf-warning);
  font-size: 11px;
  max-width: 100%;
}

.dwf-tl-hole-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-tl-hole-wait {
  flex-shrink: 0;
  opacity: 0.85;
}

.dwf-tl-ledge {
  position: absolute;
  top: 2px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 9999px;
  border: none;
  background: color-mix(in srgb, var(--dwf-card-bg) 88%, transparent);
  color: var(--dwf-text-subtle);
  font-size: 11.5px;
  cursor: pointer;
}

.dwf-tl-ledge:hover {
  color: var(--dwf-text);
  background: var(--dwf-pill-bg);
}

.dwf-tl-ledge-left {
  left: 0;
}

.dwf-tl-ledge-right {
  right: 0;
}

.dwf-tl-ledge-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.dwf-tl-ledge-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dwf-tl-scrollbar {
  position: relative;
  height: 3px;
  margin-top: 6px;
  border-radius: 9999px;
  background: transparent;
  opacity: 0.35;
  transition: opacity 150ms ease;
}

.dwf-tl-wrap:hover .dwf-tl-scrollbar {
  opacity: 0.9;
}

.dwf-tl-scrollbar-thumb {
  position: absolute;
  top: 0;
  height: 100%;
  border-radius: 9999px;
  background: var(--dwf-text-subtlest);
}

/* ============================================================
   TurnCard & Artifact Strip (Screenshot 2)
   ============================================================ */

.dwf-turncard-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 8px 0;
}

.dwf-turncard-z {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-card-bg);
  color: var(--dwf-text);
  overflow: hidden;
  --dwf-avatar-ring: var(--dwf-pill-bg);
}

.dwf-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.dwf-card-head-left {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}

.dwf-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--dwf-text-subtle);
}

.dwf-card-icon.is-running {
  color: var(--dwf-success);
}

.dwf-card-kind {
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--dwf-text-subtle);
}

.dwf-card-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--dwf-text);
}

.dwf-card-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.dwf-card-stats {
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  white-space: nowrap;
}

.dwf-card-expand-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dwf-text-subtle);
  cursor: pointer;
}

.dwf-card-expand-btn:hover {
  background: var(--dwf-surface-hover);
  color: var(--dwf-text);
}

.dwf-card-fallback-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--dwf-text-subtle);
}

.dwf-artifact-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}

.dwf-artifact-strip-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  max-width: 210px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border-subtle);
  background: color-mix(in srgb, var(--dwf-text) 3%, transparent);
  color: var(--dwf-text-subtle);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 130ms ease, color 130ms ease, border-color 130ms ease;
}

.dwf-artifact-strip-pill:hover {
  background: var(--dwf-surface-hover);
  border-color: var(--dwf-border);
  color: var(--dwf-text);
}

.dwf-artifact-strip-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ============================================================
   Run Detail / Side Pane (Screenshot 1)
   ============================================================ */

.dwf-run-detail {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  background: var(--dwf-bg);
  color: var(--dwf-text);
  font-size: 13px;
}

.dwf-run-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dwf-border-subtle);
  flex-shrink: 0;
}

.dwf-run-head-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dwf-run-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 550;
  color: var(--dwf-text);
}

.dwf-run-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.dwf-outline-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-panel);
  color: var(--dwf-text);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 130ms ease, border-color 130ms ease, opacity 130ms ease;
}

.dwf-outline-btn:hover:not(:disabled) {
  background: var(--dwf-pill-bg);
}

.dwf-outline-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.dwf-outline-btn.is-active {
  border-color: var(--dwf-accent);
}

.dwf-outline-btn.is-ghost {
  border-color: transparent;
  background: transparent;
}

.dwf-stop-square {
  fill: currentColor;
}

.dwf-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dwf-text-subtlest);
  cursor: pointer;
}

.dwf-icon-btn:hover,
.dwf-icon-btn.is-active {
  background: var(--dwf-surface-hover);
  color: var(--dwf-text);
}

.dwf-run-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}

.dwf-status-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.dwf-status-word {
  font-size: 12.5px;
  font-weight: 500;
}

.dwf-status-word.is-done {
  color: var(--dwf-success);
}

.dwf-status-word.is-running {
  color: var(--dwf-warning);
}

.dwf-status-word.is-failed {
  color: var(--dwf-danger);
}

.dwf-status-word.is-pending,
.dwf-status-word.is-waiting {
  color: var(--dwf-text-subtle);
}

.dwf-status-reason {
  font-size: 12px;
  color: var(--dwf-text-subtlest);
}

.dwf-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 6px;
  border: 1px solid var(--dwf-border);
  font-size: 11px;
  color: var(--dwf-text-subtle);
}

.dwf-chip.is-warn {
  border-color: rgba(245, 158, 11, 0.5);
  color: var(--dwf-warning);
}

.dwf-chip.is-ok {
  border-color: rgba(48, 164, 108, 0.5);
  color: var(--dwf-success);
}

.dwf-chip.is-accent {
  border-color: rgba(77, 107, 254, 0.5);
  color: var(--dwf-accent);
}

.dwf-run-lineage {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--dwf-text-subtlest);
}

.dwf-run-lineage-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dwf-text-subtle);
  cursor: pointer;
}

.dwf-run-lineage-link:hover {
  color: var(--dwf-text);
  text-decoration: underline;
}

.dwf-run-summary {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 2px;
  color: var(--dwf-text-subtle);
  font-size: 12.5px;
  line-height: 1.45;
}

.dwf-run-summary-ic {
  margin-top: 2px;
  flex-shrink: 0;
  color: var(--dwf-text-subtlest);
}

.dwf-run-summary-items {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
}

.dwf-summary-item + .dwf-summary-item::before {
  content: '·';
  margin-right: 8px;
  color: var(--dwf-text-subtlest);
}

.dwf-save-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  margin-top: 4px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-panel);
}

.dwf-input {
  height: 30px;
  min-width: 0;
  width: 100%;
  flex: 0 0 auto;
  box-sizing: border-box;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-bg);
  color: var(--dwf-text);
  font-size: 12.5px;
}

/* ============================================================
   Model Selector (built on @deepseek-ai/dsh-client-ui-primitives)
   ============================================================ */

.dwf-model-select-wrap {
  position: relative;
  min-width: 0;
  width: 100%;
}

.dwf-model-select-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  width: 100%;
}

.dwf-model-select-main {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.dwf-model-trigger {
  anchor-name: var(--dwf-model-anchor);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dwf-border));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, var(--dwf-bg));
  color: var(--dsw-alias-label-primary, var(--dwf-text));
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.dwf-model-trigger:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, var(--dwf-surface-hover));
}

.dwf-model-trigger-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}

.dwf-model-trigger-ic {
  flex: none;
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-secondary, var(--dwf-text-subtle));
}

.dwf-model-trigger-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-model-trigger-sub {
  flex: none;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--dwf-text-subtlest));
}

.dwf-model-surface {
  box-sizing: border-box;
  position: fixed;
  position-anchor: var(--dwf-model-anchor);
  top: max(12px, calc(anchor(bottom) + 4px));
  bottom: 12px;
  left: 12px;
  right: max(12px, anchor(right));
  align-self: start;
  justify-self: end;
  position-try-fallbacks: --dwf-model-above, --dwf-model-below-start, --dwf-model-above-start;
  margin: 0;
  z-index: 1100;
  display: flex;
  flex-direction: column;
  width: max-content;
  height: fit-content;
  min-width: min(max(260px, anchor-size(width)), calc(100vw - 24px));
  max-width: min(380px, calc(100vw - 24px));
  max-height: min(360px, calc(100dvh - 48px));
  overflow: hidden;
  padding: 4px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-primary);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

@position-try --dwf-model-above {
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: max(12px, calc(anchor(top) + 4px));
  align-self: end;
}

@position-try --dwf-model-below-start {
  left: max(12px, anchor(left));
  right: 12px;
  justify-self: start;
}

@position-try --dwf-model-above-start {
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: max(12px, calc(anchor(top) + 4px));
  left: max(12px, anchor(left));
  right: 12px;
  align-self: end;
  justify-self: start;
}

.dwf-model-search-row {
  position: relative;
  flex-shrink: 0;
  margin: 2px 0 3px;
}

.dwf-model-search-field {
  display: flex;
  width: 100%;
  box-sizing: border-box;
  height: 30px;
  padding: 0 8px;
  border: 0 solid transparent;
  background: transparent;
}

.dwf-model-search-field.has-query {
  padding-right: 30px;
}

.dwf-model-surface .dwf-model-search-field:focus-within,
.dwf-model-search-field:focus-within {
  border-color: transparent;
}

.dwf-model-search-field input {
  font-size: 12px;
  line-height: 18px;
}

.dwf-model-surface .dwf-model-search-field input:focus,
.dwf-model-surface .dwf-model-search-field input:focus-visible,
.dwf-model-search-field input:focus,
.dwf-model-search-field input:focus-visible {
  outline: none;
  box-shadow: none;
}

.dwf-model-search-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dwf-model-search-clear:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dwf-model-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.dwf-model-empty {
  padding: 10px 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.dwf-model-option {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 8px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.dwf-model-option:hover:not(:disabled),
.dwf-model-option:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dwf-model-option:disabled {
  color: var(--dsw-alias-label-dimmed);
  cursor: default;
}

.dwf-model-option-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--dsw-alias-label-secondary, var(--dwf-text-subtle));
}

.dwf-model-option-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.dwf-model-option-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 18px;
}

.dwf-model-option-id {
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-model-option-desc {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 2px;
  white-space: normal;
}

.dwf-model-option-check {
  display: grid;
  place-items: center;
  flex: 0 0 14px;
  color: var(--dsw-alias-label-primary);
}

.dwf-model-effort {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  max-width: 112px;
  padding: 0 9px;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dwf-border));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, var(--dwf-bg));
  color: var(--dsw-alias-label-primary, var(--dwf-text));
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dwf-model-effort:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, var(--dwf-surface-hover));
}

.dwf-model-effort-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ============================================================
   Run Config Card (p4 fix: compact ZCode settings layout)
   ============================================================ */

.dwf-run-config-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  margin-top: 6px;
  border-radius: 10px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-panel);
}

.dwf-run-config-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px 12px;
  align-items: end;
}

.dwf-run-config-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.dwf-run-config-field-wide {
  grid-column: 1 / -1;
}

.dwf-run-config-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dwf-text-subtle);
}

.dwf-run-config-control {
  height: 32px;
  padding: 0 9px;
  border-radius: var(--dsw-radius-md, 7px);
  font-size: 12.5px;
}

.dwf-run-config-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
}

.dwf-run-config-num {
  width: 56px;
  height: 32px;
  text-align: center;
  padding: 0 6px;
}

.dwf-run-config-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--dwf-border-subtle);
}

.dwf-run-config-apply {
  min-height: 28px;
  padding: 4px 12px;
  font-size: 12px;
}

/* ============================================================
   In-Sidebar Actor Conversation View (p2 fix)
   ============================================================ */

.dwf-actor-chat-view {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.dwf-actor-chat-bar {
  position: sticky;
  top: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-bg);
}

.dwf-actor-chat-identity {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}

.dwf-actor-chat-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 550;
  color: var(--dwf-text);
}

.dwf-actor-chat-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dwf-actor-chat-body {
  padding: 8px 12px 16px;
  flex: 1 1 auto;
  min-height: 0;
}

/* ============================================================
   Composer Input Dock (Todo-style compact workflow card, Item 6)
   ============================================================ */

.dwf-input-dock {
  box-sizing: border-box;
  width: calc(
    100%
    - var(--dsh-composer-side-clearance, 16px)
    - var(--dsh-composer-side-clearance, 16px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
  );
  max-width: calc(
    var(--dsh-composer-card-max-width, 768px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
    - var(--dsh-composer-dock-inset, 8px)
  );
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-specific-menu, var(--dwf-card-bg));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  box-shadow: var(--dsw-elevation-panel, 0 2px 10px rgba(0, 0, 0, 0.08));
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  border: 0;
  flex: none;
  margin: 0 auto;
  overflow: hidden;
  color: var(--dsw-alias-label-primary, var(--dwf-text));
  font-family: inherit;
}

.dwf-input-dock-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 12px;
}

.dwf-input-dock-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.dwf-input-dock-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dwf-input-dock-lead {
  display: grid;
  place-items: center;
  flex: none;
  color: var(--dsw-alias-label-tertiary, var(--dwf-text-subtlest));
}

.dwf-input-dock-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 24px;
  color: var(--dsw-alias-label-primary, var(--dwf-text));
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-input-dock-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, var(--dwf-text-subtlest));
  white-space: nowrap;
}

.dwf-input-dock-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.dwf-input-dock-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dwf-text-subtlest));
  cursor: pointer;
}

.dwf-input-dock-btn:hover:not(:disabled) {
  background: var(--dwf-surface-hover);
  color: var(--dsw-alias-label-primary, var(--dwf-text));
}

.dwf-input-dock-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 250px;
  overflow-y: auto;
  overflow-x: hidden;
  padding-top: 6px;
  border-top: 1px solid var(--dwf-border-subtle);
}

.dwf-input-dock-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.dwf-input-dock-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dwf-border-subtle);
  border-radius: 9999px;
  background: transparent;
  color: var(--dwf-text-subtle);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  flex: none;
}

.dwf-input-dock-tab.is-active {
  border-color: var(--dwf-border);
  background: var(--dwf-surface);
  color: var(--dwf-text);
}

.dwf-input-dock-tab-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-input-dock-timeline {
  --dwf-card-bg: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #19191d));
  padding: 2px 0;
  min-width: 0;
}

.dwf-input-dock-fallback {
  min-width: 0;
}

.dwf-input-dock-loading {
  padding: 6px 2px;
  font-size: 12px;
  color: var(--dwf-text-subtlest);
}

.dwf-input-dock-actors {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 4px 4px;
}

.dwf-actor-model-select {
  flex: 1 1 180px;
  min-width: 160px;
}

.dwf-save-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--dwf-text-subtle);
}

.dwf-inspector-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding-top: 6px;
}

.dwf-inspector-tab {
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dwf-text-subtle);
  font-size: 12px;
  cursor: pointer;
}

.dwf-inspector-tab:hover {
  background: var(--dwf-surface-hover);
  color: var(--dwf-text);
}

.dwf-inspector-tab.is-active {
  background: var(--dwf-pill-bg);
  color: var(--dwf-text);
}

.dwf-inspector-mode-btn {
  margin-left: auto;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dwf-border-subtle);
  background: transparent;
  color: var(--dwf-text-subtle);
  font-size: 11.5px;
  cursor: pointer;
}

.dwf-run-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.dwf-result-section {
  padding: 12px 16px;
  border-bottom: 1px solid var(--dwf-border-subtle);
}

.dwf-result-section.is-error {
  border-bottom-color: rgba(239, 68, 68, 0.3);
}

.dwf-result-label {
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  margin-bottom: 4px;
}

.dwf-result-label.is-error {
  color: var(--dwf-danger);
}

.dwf-result-hint {
  margin: 0;
  font-size: 13.5px;
  color: var(--dwf-text-subtle);
  line-height: 1.5;
}

.dwf-result-content {
  max-height: 220px;
  overflow: auto;
  font-size: 13px;
}

.dwf-result-error-msg {
  margin: 0;
  font-size: 13px;
  color: var(--dwf-text);
  white-space: pre-wrap;
}

/* ============================================================
   Vertical Phase Spine (Screenshot 1)
   ============================================================ */

.dwf-run-spine-wrap {
  padding: 6px 0 8px;
}

.dwf-spine-orphan-box {
  padding: 8px 16px;
}

.dwf-spine-list {
  display: flex;
  flex-direction: column;
}

.dwf-spine-item {
  position: relative;
}

.dwf-spine-row {
  position: relative;
  min-height: 36px;
  display: flex;
  align-items: center;
}

.dwf-spine-rail-svg {
  position: absolute;
  top: -0.5px;
  left: 0;
  bottom: -0.5px;
  height: calc(100% + 1px);
  overflow: visible;
  pointer-events: none;
  z-index: 2;
}

.dwf-spine-line {
  stroke: var(--dwf-border);
  stroke-width: 1.25;
  shape-rendering: geometricPrecision;
}

.dwf-spine-line.is-done {
  stroke: color-mix(in srgb, var(--dwf-text) 16%, transparent);
}

.dwf-spine-lamp-slot {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.dwf-spine-lamp {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

.dwf-spine-lamp-svg {
  display: block;
  overflow: visible;
}

.dwf-spine-lamp-cutout {
  fill: var(--dwf-bg);
}

.dwf-spine-lamp-core-svg {
  fill: var(--dwf-bg);
  stroke: var(--dwf-text-subtlest);
  stroke-width: 1.5;
}

.dwf-spine-lamp.is-done .dwf-spine-lamp-core-svg {
  fill: var(--dwf-success);
  stroke: none;
}

.dwf-spine-lamp.is-running .dwf-spine-lamp-core-svg {
  fill: var(--dwf-warning);
  stroke: none;
}

.dwf-spine-lamp.is-failed .dwf-spine-lamp-core-svg {
  fill: var(--dwf-danger);
  stroke: none;
}

.dwf-spine-lamp.is-done .dwf-spine-lamp-ring-svg {
  fill: var(--dwf-success);
  fill-opacity: 0.16;
}

.dwf-spine-lamp.is-failed .dwf-spine-lamp-ring-svg {
  fill: var(--dwf-danger);
  fill-opacity: 0.2;
}

.dwf-spine-lamp-halo-svg {
  fill: var(--dwf-warning);
  transform-box: fill-box;
  transform-origin: center;
  animation: dwf-pulse-halo 1.6s ease-in-out infinite;
}

.dwf-spine-lamp-hole-svg {
  fill: none;
  stroke: var(--dwf-warning);
  stroke-width: 1.35;
}

.dwf-spine-row-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  box-sizing: border-box;
  padding: 5px 14px 5px 40px;
  border: none;
  background: transparent;
  color: var(--dwf-text);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.dwf-spine-row-btn:disabled {
  cursor: default;
}

.dwf-spine-row-btn:hover:not(:disabled) {
  background: var(--dwf-surface-hover);
}

.dwf-spine-title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  line-height: 20px;
  color: var(--dwf-text);
}

.dwf-spine-hole-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 9999px;
  border: 1px dashed rgba(245, 158, 11, 0.5);
  color: var(--dwf-warning);
  font-size: 11px;
  flex-shrink: 0;
}

.dwf-spine-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-left: auto;
}

.dwf-spine-cluster {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  --dwf-avatar-ring: var(--dwf-bg);
}

.dwf-spine-faces-slot {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  width: 52px;
  flex-shrink: 0;
}

.dwf-spine-ws-icon {
  color: var(--dwf-text-subtlest);
}

.dwf-spine-faces {
  display: inline-flex;
  align-items: center;
}

.dwf-spine-face-item {
  display: inline-flex;
}

.dwf-spine-face-item + .dwf-spine-face-item {
  margin-left: -4px;
}

.dwf-spine-cluster-more {
  display: inline-block;
  width: 24px;
  text-align: left;
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  flex-shrink: 0;
}

.dwf-spine-frac {
  display: inline-block;
  min-width: 36px;
  text-align: right;
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  flex-shrink: 0;
}

.dwf-spine-rounds {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  min-width: 32px;
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  flex-shrink: 0;
}

.dwf-spine-chev {
  flex-shrink: 0;
  color: var(--dwf-text-subtlest);
  transition: transform 140ms ease;
}

.dwf-spine-chev.is-open {
  transform: rotate(90deg);
}

.dwf-spine-chev-spacer {
  width: 14px;
  flex-shrink: 0;
}

.dwf-spine-body-row {
  position: relative;
}

.dwf-spine-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 14px 10px 40px;
}

.dwf-spine-joint {
  height: 12px;
  overflow: hidden;
  line-height: 0;
}

.dwf-actor-drawer {
  margin: 6px 14px 10px;
  border: 1px solid var(--dwf-border);
  border-radius: 10px;
  background: var(--dwf-panel);
  overflow: hidden;
}

.dwf-actor-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border-bottom: 1px solid var(--dwf-border-subtle);
}

.dwf-actor-drawer-title {
  font-size: 12.5px;
  font-weight: 500;
}

/* ============================================================
   Artifacts Section (Screenshot 1)
   ============================================================ */

.dwf-artifacts-sec {
  border-top: 1px solid var(--dwf-border-subtle);
  container-type: inline-size;
  container-name: dwf-artifacts;
}

.dwf-artifacts-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 14px;
  border: none;
  background: transparent;
  color: var(--dwf-text);
  text-align: left;
  font: inherit;
  cursor: pointer;
}

.dwf-artifacts-toggle:hover {
  background: var(--dwf-surface-hover);
}

.dwf-artifacts-title {
  font-size: 13.5px;
  font-weight: 500;
}

.dwf-artifacts-count {
  font-size: 12px;
  color: var(--dwf-text-subtlest);
}

.dwf-artifacts-collapsed-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--dwf-text-subtle);
}

.dwf-artifacts-chev {
  margin-left: auto;
  color: var(--dwf-text-subtlest);
  transition: transform 140ms ease;
}

.dwf-artifacts-chev.is-open {
  transform: rotate(90deg);
}

.dwf-artifacts-primary-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 14px 12px;
}

.dwf-artifact-row {
  display: grid;
  grid-template-columns: 160px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  position: relative;
}

.dwf-artifact-row-frame {
  position: relative;
  width: 160px;
  height: 100px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-panel);
  overflow: hidden;
}

@container dwf-artifacts (max-width: 380px) {
  .dwf-artifact-row {
    grid-template-columns: 136px minmax(0, 1fr);
  }
  .dwf-artifact-row-frame {
    width: 136px;
    height: 85px;
  }
}

.dwf-artifact-row-hit {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 1px 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
}

.dwf-artifact-row-hit.is-openable {
  cursor: pointer;
}

.dwf-artifact-row-hit::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 8px;
}

.dwf-artifact-row-hit.is-openable:hover .dwf-artifact-row-title {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.dwf-artifact-row-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dwf-kind-icon,
.dwf-kind-md-svg {
  flex-shrink: 0;
  color: var(--dwf-text-subtle);
}

.dwf-artifact-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--dwf-text);
}

.dwf-artifact-ver {
  font-size: 11px;
  color: var(--dwf-text-subtlest);
}

.dwf-artifact-open-ic {
  color: var(--dwf-text-subtlest);
  opacity: 0;
  transition: opacity 130ms ease;
}

.dwf-artifact-row:hover .dwf-artifact-open-ic {
  opacity: 1;
}

.dwf-artifact-row-desc {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dwf-text-subtle);
}

.dwf-artifact-row-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-preview-doc {
  position: absolute;
  top: 0;
  left: 0;
  width: 200%;
  padding: 16px 18px;
  transform: scale(0.5);
  transform-origin: top left;
  color: var(--dwf-text);
  font-size: 13px;
  line-height: 1.5;
  pointer-events: none;
}

.dwf-preview-heading {
  font-weight: 700;
  font-size: 15px;
  margin-bottom: 6px;
  color: var(--dwf-text);
}

.dwf-preview-line {
  font-size: 12px;
  color: var(--dwf-text-subtle);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dwf-preview-spacer {
  height: 6px;
}

.dwf-preview-fade {
  position: absolute;
  inset: auto 0 0 0;
  height: 30%;
  background: linear-gradient(to bottom, transparent, var(--dwf-panel));
  pointer-events: none;
}

.dwf-preview-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.dwf-preview-preset {
  position: absolute;
  inset: 0;
  padding: 8px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
  align-content: center;
}

.dwf-preview-preset.is-table,
.dwf-preview-preset.is-board {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dwf-preview-metric {
  display: flex;
  flex-direction: column;
  padding: 3px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dwf-text) 5%, transparent);
}

.dwf-preview-metric-val {
  font-size: 12px;
  font-weight: 600;
}

.dwf-preview-metric-lbl {
  font-size: 9px;
  color: var(--dwf-text-subtlest);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-preview-table-row,
.dwf-preview-board-col {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  color: var(--dwf-text-subtle);
  padding: 2px 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--dwf-text) 4%, transparent);
}

.dwf-preview-table-cell,
.dwf-preview-board-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dwf-sheet-glyph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
}

.dwf-sheet-page {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 48px;
  padding: 7px;
  border-radius: 6px;
  border: 1px solid var(--dwf-border);
  background: color-mix(in srgb, var(--dwf-text) 4%, transparent);
}

.dwf-sheet-line {
  display: block;
  height: 2px;
  width: 75%;
  border-radius: 1px;
  background: var(--dwf-text-subtlest);
  opacity: 0.45;
}

.dwf-sheet-line.is-long {
  width: 100%;
}

.dwf-sheet-line.is-short {
  width: 55%;
}

.dwf-sheet-badge {
  align-self: flex-start;
  margin-top: 2px;
  font-size: 9px;
  font-family: ui-monospace, monospace;
  color: var(--dwf-text-subtle);
}

.dwf-artifact-index {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dwf-artifact-index.has-rule {
  padding-top: 8px;
  border-top: 1px solid var(--dwf-border-subtle);
}

.dwf-artifact-index-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dwf-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dwf-artifact-index-item:hover:not(:disabled) {
  background: var(--dwf-surface-hover);
}

.dwf-artifact-index-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.dwf-artifact-index-detail {
  font-size: 12px;
  color: var(--dwf-text-subtlest);
  flex-shrink: 0;
}

.dwf-artifact-index-chev {
  color: var(--dwf-text-subtlest);
  flex-shrink: 0;
}

.dwf-artifacts-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 180px));
  gap: 10px;
  padding: 2px 14px 12px;
}

.dwf-artifact-tile {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}

.dwf-artifact-tile-frame {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 8px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-panel);
  overflow: hidden;
}

.dwf-artifact-tile-foot {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dwf-artifact-tile-title-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.dwf-artifact-tile-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 500;
}

.dwf-artifact-tile-meta {
  font-size: 11px;
  color: var(--dwf-text-subtlest);
}

/* ============================================================
   Secondary Technical Views (Steps / Events / Source / Artifacts)
   ============================================================ */

.dwf-subview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px;
}

.dwf-subview-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.dwf-back-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-panel);
  color: var(--dwf-text-subtle);
  font-size: 12px;
  cursor: pointer;
}

.dwf-back-link:hover {
  color: var(--dwf-text);
  background: var(--dwf-surface-hover);
}

.dwf-subview-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dwf-text);
}

.dwf-subview-path {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-artifact-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dwf-chip-tab {
  height: 24px;
  padding: 0 9px;
  border-radius: 9999px;
  border: 1px solid var(--dwf-border-subtle);
  background: transparent;
  color: var(--dwf-text-subtle);
  font-size: 12px;
  cursor: pointer;
}

.dwf-chip-tab.is-active {
  background: var(--dwf-pill-bg);
  border-color: var(--dwf-border);
  color: var(--dwf-text);
}

.dwf-code-block {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border);
  background: var(--dwf-panel);
  color: var(--dwf-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  overflow: auto;
  white-space: pre;
}

.dwf-steps-list,
.dwf-events-list,
.dwf-actor-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dwf-step {
  border-radius: 8px;
  border: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-panel);
  overflow: hidden;
}

.dwf-step > .dwf-step-row {
  border: none;
  background: transparent;
}

.dwf-step > :not(summary) {
  padding: 0 10px 8px;
}

.dwf-step-row,
.dwf-event-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-panel);
  color: var(--dwf-text);
  font-size: 12.5px;
}

.dwf-step-name {
  font-weight: 500;
}

.dwf-step-site,
.dwf-event-type {
  font-size: 11.5px;
  color: var(--dwf-text-subtle);
}

.dwf-step-state,
.dwf-step-dur,
.dwf-event-seq,
.dwf-event-meta {
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-step-err {
  width: 100%;
  font-size: 12px;
  color: var(--dwf-danger);
}

.dwf-actor-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 9999px;
  border: 1px solid var(--dwf-border-subtle);
  background: var(--dwf-pill-bg);
  color: var(--dwf-text);
  font: inherit;
  cursor: pointer;
}

.dwf-actor-card:disabled {
  cursor: default;
}

.dwf-actor-card-name {
  font-size: 12.5px;
  font-weight: 500;
}

.dwf-actor-card-model {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-empty-subtle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 14px;
  font-size: 12.5px;
  color: var(--dwf-text-subtlest);
}

.dwf-run-horizontal-tl {
  padding: 10px 14px;
}

.dwf-load-state,
.dwf-loading {
  padding: 18px 16px;
  gap: 10px;
}

.dwf-run-load-title {
  font-size: 14px;
  font-weight: 550;
}

.dwf-error-banner {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  background: rgba(239, 68, 68, 0.08);
  color: var(--dwf-danger);
  font-size: 12px;
}

.dwf-inline-actions {
  display: flex;
  gap: 8px;
}

.dwf-kvtable {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.dwf-kvtable th,
.dwf-kvtable td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--dwf-border-subtle);
  text-align: left;
  vertical-align: top;
}

.dwf-kvtable th {
  width: 30%;
  color: var(--dwf-text-subtle);
  font-weight: 500;
}

@media (prefers-reduced-motion: reduce) {
  .dwf-arrive,
  .dwf-spin,
  .dwf-whale-running,
  .dwf-tl-lamp-halo-svg,
  .dwf-spine-lamp-halo-svg {
    animation: none !important;
  }
}
`;
