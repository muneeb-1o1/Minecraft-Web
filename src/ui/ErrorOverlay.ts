export interface DiagnosticEvent {
  ts: number;
  source: string;
  message: string;
  stack?: string;
}

const MAX_DIAGNOSTIC_EVENTS = 40;
const diagnosticRing: DiagnosticEvent[] = [];
let overlayInstalled = false;
let activeOverlayEl: HTMLElement | null = null;

function isBenignRuntimeMessage(msg: string): boolean {
  return /ResizeObserver loop|pointer.?lock|user has exited the lock|NotAllowedError.*pointer/i.test(msg);
}

export function recordDiagnosticEvent(source: string, message: string, stack?: string): void {
  const cleanMsg = String(message || 'Unknown error').slice(0, 500);
  const cleanSource = String(source || 'app').slice(0, 64);
  const cleanStack = stack ? String(stack).slice(0, 1800) : undefined;
  diagnosticRing.push({
    ts: Date.now(),
    source: cleanSource,
    message: cleanMsg,
    ...(cleanStack ? { stack: cleanStack } : {})
  });
  while (diagnosticRing.length > MAX_DIAGNOSTIC_EVENTS) {
    diagnosticRing.shift();
  }
}

export function getDiagnosticEvents(): ReadonlyArray<DiagnosticEvent> {
  return diagnosticRing.slice();
}

export function clearDiagnosticEvents(): void {
  diagnosticRing.length = 0;
}

export function formatDiagnosticReport(extra?: Record<string, string>): string {
  const lines: string[] = [
    'Minecraft Web (Horizon Edition) — Diagnostic Report',
    `Timestamp: ${new Date().toISOString()}`
  ];

  if (typeof window !== 'undefined') {
    const w = window.innerWidth || 0;
    const h = window.innerHeight || 0;
    const dpr = window.devicePixelRatio || 1;
    lines.push(`Viewport: ${w}x${h} @ ${dpr}x`);
  }
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    lines.push(`UserAgent: ${navigator.userAgent}`);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v) lines.push(`${k}: ${v}`);
    }
  }

  lines.push('', `Recent Events (${diagnosticRing.length}):`);
  for (const ev of diagnosticRing) {
    const iso = new Date(ev.ts).toISOString();
    lines.push(`[${iso}] (${ev.source}) ${ev.message}`);
    if (ev.stack) {
      lines.push(ev.stack.split('\n').slice(0, 6).join('\n'));
    }
  }
  return lines.join('\n');
}

function showCrashOverlay(headline: string, detail?: string): void {
  if (typeof document === 'undefined' || !document.body) return;

  if (activeOverlayEl && activeOverlayEl.isConnected) {
    const msgEl = activeOverlayEl.querySelector('[data-role="crash-message"]');
    if (msgEl) msgEl.textContent = headline;
    const detailEl = activeOverlayEl.querySelector('[data-role="crash-detail"]');
    if (detailEl) detailEl.textContent = detail || '';
    return;
  }

  const root = document.createElement('div');
  root.id = 'global-error-overlay';
  root.setAttribute('role', 'alertdialog');
  root.setAttribute('aria-live', 'assertive');
  root.style.position = 'fixed';
  root.style.inset = '0';
  root.style.zIndex = '99999';
  root.style.display = 'flex';
  root.style.alignItems = 'center';
  root.style.justifyContent = 'center';
  root.style.padding = '16px';
  root.style.background = 'rgba(7, 10, 18, 0.78)';
  root.style.backdropFilter = 'blur(4px)';

  const card = document.createElement('div');
  card.style.maxWidth = '520px';
  card.style.width = '100%';
  card.style.background = '#111827';
  card.style.border = '2px solid #ef4444';
  card.style.borderRadius = '8px';
  card.style.padding = '18px';
  card.style.color = '#f8fafc';
  card.style.fontFamily = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  card.style.boxShadow = '0 18px 48px rgba(0, 0, 0, 0.65)';

  const title = document.createElement('h3');
  title.textContent = 'Something went wrong';
  title.style.margin = '0 0 8px 0';
  title.style.fontSize = '18px';
  title.style.color = '#fca5a5';

  const msg = document.createElement('div');
  msg.setAttribute('data-role', 'crash-message');
  msg.textContent = headline;
  msg.style.fontSize = '13px';
  msg.style.marginBottom = '10px';
  msg.style.wordBreak = 'break-word';

  const detailBox = document.createElement('pre');
  detailBox.setAttribute('data-role', 'crash-detail');
  detailBox.textContent = detail || '';
  detailBox.style.margin = '0 0 14px 0';
  detailBox.style.padding = '8px';
  detailBox.style.maxHeight = '140px';
  detailBox.style.overflow = 'auto';
  detailBox.style.background = '#090d16';
  detailBox.style.borderRadius = '4px';
  detailBox.style.fontSize = '11px';
  detailBox.style.color = '#cbd5e1';
  detailBox.style.whiteSpace = 'pre-wrap';

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.gap = '8px';
  actions.style.flexWrap = 'wrap';

  const makeBtn = (label: string, bg: string) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.style.padding = '8px 12px';
    btn.style.borderRadius = '4px';
    btn.style.border = '1px solid rgba(255,255,255,0.2)';
    btn.style.background = bg;
    btn.style.color = '#fff';
    btn.style.fontSize = '12px';
    btn.style.fontWeight = '600';
    btn.style.cursor = 'pointer';
    return btn;
  };

  const copyBtn = makeBtn('Copy Report', '#2563eb');
  copyBtn.addEventListener('click', () => {
    const report = formatDiagnosticReport();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(report)
        .then(() => {
          copyBtn.textContent = 'Copied!';
        })
        .catch(() => {
          copyBtn.textContent = 'Copy Failed';
        });
    }
  });

  const reloadBtn = makeBtn('Reload', '#16a34a');
  reloadBtn.addEventListener('click', () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  });

  const dismissBtn = makeBtn('Dismiss', '#334155');
  dismissBtn.addEventListener('click', () => {
    root.remove();
    if (activeOverlayEl === root) activeOverlayEl = null;
  });

  actions.appendChild(copyBtn);
  actions.appendChild(reloadBtn);
  actions.appendChild(dismissBtn);

  card.appendChild(title);
  card.appendChild(msg);
  if (detail) card.appendChild(detailBox);
  card.appendChild(actions);
  root.appendChild(card);

  document.body.appendChild(root);
  activeOverlayEl = root;
}

export function installGlobalErrorOverlay(): void {
  if (overlayInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return;
  }
  overlayInstalled = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    const message = event.error instanceof Error ? event.error.message : String(event.message || 'Uncaught error');
    if (isBenignRuntimeMessage(message)) return;
    const stack = event.error instanceof Error ? event.error.stack : `${event.filename || ''}:${event.lineno || 0}`;
    recordDiagnosticEvent('window.error', message, stack);
    showCrashOverlay(message, stack);
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const message = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    if (isBenignRuntimeMessage(message)) return;
    const stack = reason instanceof Error ? reason.stack : undefined;
    recordDiagnosticEvent('unhandledrejection', message, stack);
    showCrashOverlay(message, stack);
  });
}
