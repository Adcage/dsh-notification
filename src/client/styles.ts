/**
 * Styles for dsh-notification settings row.
 * Uses only DSH `--dsw-alias-*` theme tokens so light/dark modes stay native,
 * and stacks cleanly on narrow mobile viewports.
 */

const STYLE_ID = 'dsh-notification-styles'

const CSS = `
.dsh-notif-row {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.2));
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-notif-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.dsh-notif-copy {
  min-width: 0;
  flex: 1 1 auto;
}

.dsh-notif-title {
  font-size: 14px;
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
.dsh-notif-btn:focus-visible {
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

.dsh-notif-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.dsh-notif-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: 6px;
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

@media (max-width: 480px) {
  .dsh-notif-main {
    align-items: flex-start;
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
