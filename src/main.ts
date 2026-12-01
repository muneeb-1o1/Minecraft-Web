import { SoundManager } from './audio/SoundManager';
import { MainMenu, WorldSaveMetadata } from './ui/MainMenu';
import { WorldStorage } from './persistence/WorldStorage';

function bootShell() {
  const canvas = document.getElementById('webgl-canvas') as HTMLCanvasElement;
  const sounds = new SoundManager();
  const mainMenu = new MainMenu(sounds);
  let pendingLaunch: WorldSaveMetadata | null = null;
  let engineLoaded = false;

  mainMenu.setVistaWarmupStatus(false, 'Loading Engine...');
  mainMenu.onStartWorld = (meta: WorldSaveMetadata) => {
    if (!engineLoaded) {
      pendingLaunch = meta;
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

  // Defer heavy Three.js + World + TextureAtlas bundle until initial HTML UI paints
  const loadEngine = () => {
    void import('./GameEngine').then(({ Game }) => {
      engineLoaded = true;
      new Game(canvas, sounds, mainMenu, pendingLaunch);
    });
  };

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(loadEngine));
  } else {
    setTimeout(loadEngine, 0);
  }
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
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
