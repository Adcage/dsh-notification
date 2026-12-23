/**
 * Styles for dsh-notification settings row.
 * Uses only DSH `--dsw-alias-*` theme tokens so light/dark modes stay native,
 * and stacks cleanly on narrow mobile viewports (e.g. 390px) with zero overflow.
 */

const STYLE_ID = 'dsh-notification-styles'

const CSS = `
.dsh-notif-row,
.dsh-notif-row *,
.dsh-notif-page,
.dsh-notif-page * {
  box-sizing: border-box;
}

.dsh-notif-page {
  width: 100%;
  height: 100%;
  min-width: 0;
  max-width: 100%;
  overflow-y: auto;
  padding: 20px 24px 32px;
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-notif-page--main {
  height: 100%;
  overflow-y: auto;
  background: var(--dsw-alias-bg-layer-1, transparent);
}

.dsh-notif-page-inner {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.dsh-notif-page-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 4px;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-page-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-notif-page-title {
  margin: 0;
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-page-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
  background: var(--dsw-alias-bg-layer-2, transparent);
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-tab {
  appearance: none;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  padding: 7px 12px;
  min-height: 32px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
  white-space: nowrap;
}

.dsh-notif-tab:hover {
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.08));
}

.dsh-notif-tab[aria-selected="true"] {
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.16));
  border-color: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.35));
  font-weight: 600;
}

.dsh-notif-tab:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, currentColor);
  outline-offset: 2px;
}

.dsh-notif-tabpanel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, currentColor);
  background: var(--dsw-alias-bg-layer-2, transparent);
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-card > .dsh-notif-prefs,
.dsh-notif-card > .dsh-notif-section {
  padding-top: 0;
  border-top: none;
}

.dsh-notif-row {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 0;
  min-width: 0;
  max-width: 100%;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-notif-main,
.dsh-notif-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-copy {
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-notif-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}

.dsh-notif-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-label {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-desc {
  margin-top: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, inherit);
  opacity: 0.85;
  overflow-wrap: anywhere;
}

.dsh-notif-scope-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3));
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, inherit);
  max-width: 100%;
  overflow-wrap: anywhere;
}

.dsh-notif-scope-tag[data-override="true"] {
  border-color: var(--dsw-alias-border-l1, currentColor);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}

.dsh-notif-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px 8px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-switch {
  position: relative;
  flex: 0 0 auto;
  width: 36px;
  height: 20px;
  padding: 2px;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.dsh-notif-switch[aria-checked="true"] {
  background: var(--dsw-alias-brand-primary, var(--dsw-alias-interactive-bg-active, currentColor));
  border-color: transparent;
}

.dsh-notif-switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.dsh-notif-switch:focus-visible,
.dsh-notif-btn:focus-visible,
.dsh-notif-select:focus-visible,
.dsh-notif-expand-btn:focus-visible,
.dsh-notif-link-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, currentColor);
  outline-offset: 2px;
}

.dsh-notif-thumb {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary, currentColor);
  transform: translateX(0);
  transition: transform 140ms ease;
}

.dsh-notif-switch[aria-checked="true"] .dsh-notif-thumb {
  background: var(--dsw-alias-bg-layer-1, #fff);
  transform: translateX(16px);
}

.dsh-notif-select {
  appearance: auto;
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: 6px;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  cursor: pointer;
}

.dsh-notif-select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.dsh-notif-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: 6px;
  min-height: 32px;
  padding: 5px 12px;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  cursor: pointer;
  max-width: 100%;
  white-space: normal;
  text-align: center;
}

.dsh-notif-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
}

.dsh-notif-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.dsh-notif-btn--primary {
  border-color: var(--dsw-alias-brand-primary, var(--dsw-alias-border-l1, currentColor));
  background: var(--dsw-alias-brand-primary, var(--dsw-alias-bg-layer-2, transparent));
  color: var(--dsw-alias-bg-layer-1, inherit);
}

.dsh-notif-btn--primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-brand-primary, var(--dsw-alias-bg-layer-2, transparent));
}

.dsh-notif-link-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 4px 6px;
  min-height: 28px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, inherit);
  text-decoration: underline;
  cursor: pointer;
  max-width: 100%;
  white-space: normal;
  text-align: left;
}

.dsh-notif-link-btn:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-notif-link-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.dsh-notif-note {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-error {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary, inherit);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.dsh-notif-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25));
  background: var(--dsw-alias-bg-layer-2, transparent);
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-banner--permission {
  align-items: flex-start;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-brand-primary, var(--dsw-alias-border-l1, currentColor));
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-layer-2, transparent));
}

.dsh-notif-banner-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 220px;
  min-width: 0;
}

.dsh-notif-banner-title {
  font-size: 13px;
  line-height: 19px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
}

.dsh-notif-banner-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-prefs {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-prefs[data-muted="true"] {
  opacity: 0.72;
}

.dsh-notif-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-expand-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 6px 0;
  min-height: 36px;
  width: 100%;
  max-width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  text-align: left;
  color: var(--dsw-alias-label-primary, inherit);
  cursor: pointer;
}

.dsh-notif-expand-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-notif-chevron {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary, inherit);
  transition: transform 140ms ease;
}

.dsh-notif-expand-btn[aria-expanded="true"] .dsh-notif-chevron {
  transform: rotate(90deg);
}

.dsh-notif-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0 4px 8px;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-subsection {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  border-left: none;
  border-right: none;
  border-bottom: none;
  margin: 0;
  min-width: 0;
  max-width: 100%;
}

.dsh-notif-subsection-title {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary, inherit);
  overflow-wrap: anywhere;
  padding: 0;
}

.dsh-notif-diag-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.dsh-notif-diag-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, inherit);
  min-width: 0;
}

.dsh-notif-diag-value {
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}

.dsh-notif-diag-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.dsh-notif-diag-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16));
  font-size: 12px;
  line-height: 18px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.dsh-notif-diag-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--dsw-alias-label-secondary, inherit);
}

@media (max-width: 480px) {
  .dsh-notif-page {
    padding: 14px 12px 24px;
  }

  .dsh-notif-card {
    padding: 12px;
  }

  .dsh-notif-banner--permission {
    flex-direction: column;
    align-items: stretch;
  }

  .dsh-notif-banner-actions {
    align-items: stretch;
  }

  .dsh-notif-banner--permission .dsh-notif-btn--primary {
    width: 100%;
  }

  .dsh-notif-main {
    align-items: flex-start;
  }

  .dsh-notif-field {
    flex-direction: column;
    align-items: stretch;
  }

  .dsh-notif-control {
    justify-content: flex-start;
  }

  .dsh-notif-select {
    width: 100%;
    min-height: 36px;
  }

  .dsh-notif-btn {
    min-height: 36px;
  }
}

.dsh-notif-row-marker {
  display: none;
  pointer-events: none;
}

[data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="completed"]) {
  background-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #10b981) 11%, transparent);
  box-shadow: inset 3px 0 0 var(--dsw-alias-state-success-primary, #10b981);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}

[data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="waiting"]) {
  background-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 13%, transparent);
  box-shadow: inset 3px 0 0 var(--dsw-alias-state-warn-primary, #f59e0b);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}

[data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="failed"]) {
  background-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ef4444) 12%, transparent);
  box-shadow: inset 3px 0 0 var(--dsw-alias-state-error-primary, #ef4444);
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}

@media (hover: hover) {
  [data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="completed"]):hover {
    background-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #10b981) 17%, var(--dsw-alias-interactive-bg-hover, transparent));
  }

  [data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="waiting"]):hover {
    background-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 19%, var(--dsw-alias-interactive-bg-hover, transparent));
  }

  [data-row-key^="session:"][role="treeitem"]:not([aria-selected="true"]):has([data-dsh-notif-unread="failed"]):hover {
    background-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ef4444) 18%, var(--dsw-alias-interactive-bg-hover, transparent));
  }
}
`

export function injectStyles(): void {
  if (typeof document === 'undefined' || !document.head) return
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}
