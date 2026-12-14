import { MenuClickAudio } from './audio/MenuClickAudio';
import { MainMenu, WorldSaveMetadata } from './ui/MainMenu';
import { WorldStorage } from './persistence/WorldStorage';
import { parseLaunchParams } from './config/ShareLink';
import { installGlobalErrorOverlay } from './ui/ErrorOverlay';

function bootShell() {
  installGlobalErrorOverlay();
  const canvas = document.getElementById('webgl-canvas') as HTMLCanvasElement;
  const sounds = new MenuClickAudio();
  const mainMenu = new MainMenu(sounds);
  let pendingLaunch: WorldSaveMetadata | null = null;
  let engineLoaded = false;

  const search = typeof window !== 'undefined' ? window.location?.search || '' : '';
  const launchParams = parseLaunchParams(search);
  if (!launchParams.bench && launchParams.seed !== undefined && !launchParams.room) {
    pendingLaunch = mainMenu.ensureSharedWorldMeta({
      seed: launchParams.seed,
      name: launchParams.name,
      gameMode: launchParams.gameMode,
      worldType: launchParams.worldType
    });
  }

  mainMenu.onStartWorld = (meta: WorldSaveMetadata) => {
    if (!engineLoaded) {
      pendingLaunch = meta;
      mainMenu.setVistaWarmupStatus(false, 'Entering World...');
    }
  };
  mainMenu.onDeleteWorld = (worldId: string) => {
    void WorldStorage.deleteWorld(worldId);
  };
  mainMenu.onToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const startEngineLoad = () => {
    void import('./GameEngine').then(({ Game }) => {
      engineLoaded = true;
      new Game(canvas, undefined, mainMenu, pendingLaunch);
    });
  };

  if (pendingLaunch || launchParams.room || launchParams.bench || launchParams.edition === 'v1.0') {
    startEngineLoad();
  } else if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      setTimeout(startEngineLoad, 0);
    });
  } else {
    setTimeout(startEngineLoad, 0);
  }
}

export function warmServiceWorkerAssetCache() {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof performance === 'undefined' ||
    typeof performance.getEntriesByType !== 'function'
  ) {
    return;
  }
  const urls = Array.from(
    new Set(
      performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((url) => url.includes('/assets/') || url.includes('/fonts/'))
    )
  );
  if (urls.length === 0) return;
  void navigator.serviceWorker.ready
    .then((reg) => {
      reg.active?.postMessage({ type: 'CACHE_URLS', urls });
    })
    .catch(() => {});
}

function showSwUpdateToast(worker: ServiceWorker) {
  if (typeof document === 'undefined' || !document.body) return;
  if (document.getElementById('sw-update-toast')) return;

  const toast = document.createElement('div');
  toast.id = 'sw-update-toast';
  toast.style.position = 'fixed';
  toast.style.bottom = '16px';
  toast.style.right = '16px';
  toast.style.zIndex = '99990';
  toast.style.display = 'flex';
  toast.style.alignItems = 'center';
  toast.style.gap = '10px';
  toast.style.padding = '10px 14px';
  toast.style.borderRadius = '6px';
  toast.style.background = 'rgba(15, 23, 42, 0.94)';
  toast.style.border = '1px solid #38bdf8';
  toast.style.color = '#f8fafc';
  toast.style.fontFamily = 'system-ui, -apple-system, Segoe UI, sans-serif';
  toast.style.fontSize = '13px';
  toast.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.45)';

  const label = document.createElement('span');
  label.textContent = 'New version available';

  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.textContent = 'Reload';
  reloadBtn.style.padding = '5px 10px';
  reloadBtn.style.borderRadius = '4px';
  reloadBtn.style.border = 'none';
  reloadBtn.style.background = '#22c55e';
  reloadBtn.style.color = '#052e16';
  reloadBtn.style.fontWeight = '700';
  reloadBtn.style.cursor = 'pointer';

  let reloading = false;
  reloadBtn.addEventListener('click', () => {
    if (reloading) return;
    reloading = true;
    reloadBtn.disabled = true;
    navigator.serviceWorker?.addEventListener(
      'controllerchange',
      () => {
        window.location.reload();
      },
      { once: true }
    );
    worker.postMessage({ type: 'SKIP_WAITING' });
  });

  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.textContent = 'Later';
  dismissBtn.style.padding = '5px 8px';
  dismissBtn.style.borderRadius = '4px';
  dismissBtn.style.border = '1px solid rgba(255,255,255,0.2)';
  dismissBtn.style.background = 'transparent';
  dismissBtn.style.color = '#cbd5e1';
  dismissBtn.style.cursor = 'pointer';
  dismissBtn.addEventListener('click', () => toast.remove());

  toast.appendChild(label);
  toast.appendChild(reloadBtn);
  toast.appendChild(dismissBtn);
  document.body.appendChild(toast);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', bootShell);
  } else {
    bootShell();
  }
}

if (
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  (import.meta as unknown as { env?: { PROD?: boolean } }).env?.PROD
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          showSwUpdateToast(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              showSwUpdateToast(installing);
            }
          });
        });
        setTimeout(() => warmServiceWorkerAssetCache(), 1200);
      })
      .catch(() => {});
  });
}
