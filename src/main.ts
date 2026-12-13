import { SoundManager } from './audio/SoundManager';
import { MainMenu, WorldSaveMetadata } from './ui/MainMenu';
import { WorldStorage } from './persistence/WorldStorage';
import { parseLaunchParams } from './config/ShareLink';

function bootShell() {
  const canvas = document.getElementById('webgl-canvas') as HTMLCanvasElement;
  const sounds = new SoundManager();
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
      new Game(canvas, sounds, mainMenu, pendingLaunch);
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
      .then(() => {
        setTimeout(() => warmServiceWorkerAssetCache(), 1200);
      })
      .catch(() => {});
  });
}
