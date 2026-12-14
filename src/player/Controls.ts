import { DisposableBag } from '../core/Disposables';
import { DEFAULT_KEYBINDS, KeybindAction, KeybindMap, sanitizeKeybinds } from './Keybinds';

export type TouchControlMode = 'auto' | 'on' | 'off';

export function isEligibleMobileDevice(env?: { win?: any; nav?: any }): boolean {
  const win = env?.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nav = env?.nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  if (!win) return false;
  const coarseNoHover = win.matchMedia?.('(pointer: coarse) and (hover: none)')?.matches ?? false;
  const anyFine = win.matchMedia?.('(any-pointer: fine)')?.matches ?? false;
  const hasTouch =
    'ontouchstart' in win ||
    (nav !== undefined && nav.maxTouchPoints > 0);
  const mobileUa =
    nav !== undefined &&
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(nav.userAgent || '');
  return (coarseNoHover && !anyFine) || (mobileUa && hasTouch && !anyFine);
}

export class Controls {
  public readonly disposables: DisposableBag = new DisposableBag();
  public keys: Map<string, boolean> = new Map();
  public mouseLook: { dx: number; dy: number } = { dx: 0, dy: 0 };
  public isLocked: boolean = false;
  public mouseLeftDown: boolean = false;
  public mouseRightDown: boolean = false;
  public onLeftClick?: () => void;
  public onRightClick?: () => void;
  public onRightClickUp?: () => void;
  public onSlotSelect?: (slotIndex: number) => void;
  public onZoom?: (delta: number) => boolean | void;
  public onToggleInventory?: () => void;
  public onTogglePause?: () => void;
  public onToggleFly?: (source?: 'key' | 'double_space') => void;
  public onToggleDebug?: () => void;
  public onTogglePerspective?: () => void;
  public onToggleHud?: () => void;
  public onTakeScreenshot?: () => void;
  public onOpenChat?: (withSlash?: boolean) => void;
  public onTabList?: (visible: boolean) => void;
  public onDropItem?: () => void;
  public onToggleVoiceMic?: () => void;
  public onToggleVoiceSpeaker?: () => void;
  public onToggleVoiceMode?: () => void;
  public onEmote?: (emote: 'wave' | 'celebrate' | 'here') => void;
  public onPointerLock?: () => void;
  public onPointerUnlock?: () => void;
  public canLockPointer?: () => boolean;
  private pointerLockNonce: number = 0;
  public onFullscreenChange?: (active: boolean) => void;
  public onFullscreenAttempt?: (result: { active: boolean; supported: boolean }) => void;
  public onOrientationChange?: (locked: boolean) => void;
  public onOrientationAttempt?: (result: { locked: boolean; supported: boolean }) => void;

  // Touch screen controls settings
  public touchMode: TouchControlMode = 'auto';
  public touchEnabled: boolean = false;
  public touchSensitivity: number = 1.0;
  public touchInvertPitch: boolean = false;
  public touchTapMode: 'place' | 'mine' = 'place';
  public touchPinchZoom: boolean = true;
  public hapticsEnabled: boolean = true;

  // Fullscreen & screen orientation state
  public isLandscapeLocked: boolean = false;
  public orientationPreference: 'auto' | 'landscape' = 'auto';

  // Virtual analog movement & actions
  public moveAxisX: number = 0;
  public moveAxisY: number = 0;
  public virtualSprint: boolean = false;
  public virtualSprintLock: boolean = false;
  public virtualSneak: boolean = false;
  private flightUiActive: boolean = false;

  // Rebindable keybinds & Gamepad state
  public keybinds: KeybindMap = { ...DEFAULT_KEYBINDS };
  public onSlotCycle?: (delta: number) => void;
  private gamepadActionsDown: Set<KeybindAction> = new Set();
  private prevGamepadButtons: boolean[] = [];
  private gamepadAxisActive: boolean = false;
  private gamepadRightTriggerDown: boolean = false;
  private gamepadLeftTriggerDown: boolean = false;
  private lastGamepadATime: number = 0;

  // Persistent result object to avoid per-frame allocations in consumeMouseLook()
  private readonly lookDeltaResult: { dx: number; dy: number } = { dx: 0, dy: 0 };

  // Cached DOM references for hot touch handlers
  private actionPadEl: HTMLElement | null = null;
  private touchCornerActionsEl: HTMLElement | null = null;
  private joystickZoneEl: HTMLElement | null = null;
  private joystickKnobEl: HTMLElement | null = null;
  private touchSprintBtnEl: HTMLElement | null = null;
  private touchFullscreenBtnEl: HTMLElement | null = null;
  private touchRotateBtnEl: HTMLElement | null = null;
  private titleScreenEl: HTMLElement | null = null;

  // Touch tracking internal state
  private activeTouchId: number | null = null;
  private joystickTouchId: number | null = null;
  private joystickOriginX: number = 0;
  private joystickOriginY: number = 0;
  private touchStartX: number = 0;
  private touchStartY: number = 0;
  private lastTouchX: number = 0;
  private lastTouchY: number = 0;
  private touchStartTime: number = 0;
  private isTouchDragging: boolean = false;
  private touchHoldTriggered: boolean = false;
  private touchHoldTimer: number | null = null;
  private isPinching: boolean = false;
  private lastPinchDist: number = 0;

  private canvas: HTMLCanvasElement;
  private lastSpaceTime: number = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    if (typeof document !== 'undefined') {
      this.actionPadEl = document.getElementById('touch-action-pad');
      this.touchCornerActionsEl = document.getElementById('touch-corner-actions');
      this.joystickZoneEl = document.getElementById('touch-joystick-zone');
      this.joystickKnobEl = document.getElementById('touch-joystick-knob');
      this.touchSprintBtnEl = document.getElementById('touch-sprint-btn');
      this.touchFullscreenBtnEl = document.getElementById('touch-fullscreen-btn');
      this.touchRotateBtnEl = document.getElementById('touch-rotate-btn');
      this.titleScreenEl = document.getElementById('title-screen');
    }
    this.initEvents();
    this.initTouchListeners();
    this.initTouchDpad();
  }

  public dispose(): void {
    this.resetTransientInputs();
    this.disposables.dispose();
  }

  private isTypingInField(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
  }

  private initEvents() {
    // Pointer lock change listener
    this.disposables.listen(document, 'pointerlockchange', () => {
      const wasLocked = this.isLocked;
      this.isLocked = document.pointerLockElement === this.canvas;
      if (this.isLocked) {
        if (this.canLockPointer && !this.canLockPointer()) {
          this.isLocked = false;
          this.unlockPointer();
          return;
        }
        this.canvas.focus();
        this.onPointerLock?.();
      } else {
        this.keys.clear();
        this.mouseLeftDown = false;
        this.mouseRightDown = false;
        if (wasLocked) {
          this.onPointerUnlock?.();
        }
      }
    });

    // Fullscreen state synchronization (handles ESC key exits and browser UI toggles)
    const handleFullscreenChange = () => {
      const active = this.isFullscreenActive();
      this.syncFullscreenButtonState();
      this.onFullscreenChange?.(active);
    };
    this.disposables.listen(document, 'fullscreenchange', handleFullscreenChange);
    this.disposables.listen(document, 'webkitfullscreenchange', handleFullscreenChange);

    // Click canvas to automatically lock pointer and focus game
    this.disposables.listen(this.canvas, 'click', () => {
      if (!this.isLocked) {
        this.lockPointer();
      }
    });

    // Reset keys when window loses focus to prevent key jamming / stuck keys
    this.disposables.listen(window, 'blur', () => {
      this.resetTransientInputs();
      this.mouseLook.dx = 0;
      this.mouseLook.dy = 0;
    });

    // Mouse movement with Chromium pointer-lock warp spike rejection
    this.disposables.listen(window, 'mousemove', (ev: Event) => {
      const e = ev as MouseEvent;
      if (this.isLocked) {
        if (Math.abs(e.movementX) > 160 || Math.abs(e.movementY) > 160) return;
        this.mouseLook.dx += e.movementX;
        this.mouseLook.dy += e.movementY;
      }
    });

    // Mouse buttons
    this.disposables.listen(window, 'mousedown', (ev: Event) => {
      const e = ev as MouseEvent;
      if (!this.isLocked) return;
      if (e.button === 0) {
        this.mouseLeftDown = true;
        this.onLeftClick?.();
      } else if (e.button === 2) {
        this.mouseRightDown = true;
        this.onRightClick?.();
      }
    });

    this.disposables.listen(window, 'mouseup', (ev: Event) => {
      const e = ev as MouseEvent;
      if (e.button === 0) this.mouseLeftDown = false;
      if (e.button === 2) {
        this.mouseRightDown = false;
        this.onRightClickUp?.();
      }
    });

    this.disposables.listen(window, 'contextmenu', (e: Event) => {
      e.preventDefault();
    });

    // Mouse wheel for hotbar selection (or zoom when in isometric/third person or when Shift is held)
    this.disposables.listen(window, 'wheel', (ev: Event) => {
      const e = ev as WheelEvent;
      if (!this.isLocked) return;
      const delta = Math.sign(e.deltaY);
      let consumed = false;
      if (this.onZoom) {
        const res = this.onZoom(delta);
        if (res === true) {
          consumed = true;
        }
      }
      if (!consumed) {
        if (this.onSlotCycle) {
          this.onSlotCycle(delta);
        } else if (this.onSlotSelect) {
          // Delta > 0 moves right, delta < 0 moves left
          this.onSlotSelect(delta);
        }
      }
    }, { passive: true });

    // Keyboard events
    this.disposables.listen(window, 'keydown', (ev: Event) => {
      const e = ev as KeyboardEvent;
      // Ignore hotkeys whenever user is typing or interacting with INPUT, TEXTAREA, or SELECT
      if (this.isTypingInField()) {
        const activeEl = document.activeElement as HTMLElement | null;
        const chatInput = document.getElementById('chat-input') as HTMLInputElement | null;
        if (e.code === 'Escape') {
          if (chatInput && activeEl === chatInput) {
            chatInput.blur();
            chatInput.value = '';
            document.getElementById('chat-container')?.classList.add('hidden');
          } else {
            activeEl?.blur();
          }
        }
        return;
      }

      // Skip tracking raw movement keys while menu modals cover the viewport
      const titleBlocking =
        this.titleScreenEl && !this.titleScreenEl.classList.contains('hidden');
      const modalBlocking =
        titleBlocking ||
        !(document.getElementById('multiplayer-screen')?.classList.contains('hidden') ?? true) ||
        !(document.getElementById('world-select-screen')?.classList.contains('hidden') ?? true) ||
        !(document.getElementById('create-world-screen')?.classList.contains('hidden') ?? true) ||
        !(document.getElementById('options-screen')?.classList.contains('hidden') ?? true) ||
        !(document.getElementById('controls-screen')?.classList.contains('hidden') ?? true) ||
        !(document.getElementById('v1-milestone-screen')?.classList.contains('hidden') ?? true);

      if (modalBlocking) {
        if (e.code === 'Escape' && !e.repeat) {
          this.onTogglePause?.();
        }
        return;
      }

      this.keys.set(e.code, true);

      // Number keys 1-9
      if (e.code.startsWith('Digit')) {
        const digit = parseInt(e.code.replace('Digit', ''), 10);
        if (digit >= 1 && digit <= 9) {
          this.onSlotSelect?.(digit - 1);
        }
      }

      // Jump double-tap for creative flight toggle (guard against OS key-repeat!)
      if (e.code === this.keybinds.jump && !e.repeat) {
        const now = performance.now();
        if (now - this.lastSpaceTime < 300) {
          this.onToggleFly?.('double_space');
          this.lastSpaceTime = 0;
        } else {
          this.lastSpaceTime = now;
        }
      }

      // Rebindable hotkeys & zoom aliases
      if (e.code === this.keybinds.inventory) {
        if (!e.repeat) this.onToggleInventory?.();
      } else if (e.code === this.keybinds.fly) {
        if (!e.repeat) this.onToggleFly?.('key');
      } else if (e.code === this.keybinds.drop) {
        this.onDropItem?.();
      } else if (e.code === this.keybinds.hud) {
        e.preventDefault();
        if (!e.repeat) this.onToggleHud?.();
      } else if (e.code === this.keybinds.screenshot) {
        e.preventDefault();
        if (!e.repeat) this.onTakeScreenshot?.();
      } else if (e.code === this.keybinds.debug) {
        e.preventDefault();
        if (!e.repeat) this.onToggleDebug?.();
      } else if (
        e.code === this.keybinds.camera ||
        (this.keybinds.camera === 'KeyC' && e.code === 'F5' && !this.isCodeBound('F5'))
      ) {
        e.preventDefault();
        if (!e.repeat) this.onTogglePerspective?.();
      } else if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.code === 'BracketLeft') {
        this.onZoom?.(1); // Zoom out
      } else if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.code === 'BracketRight') {
        this.onZoom?.(-1); // Zoom in
      } else if (
        e.code === this.keybinds.chat ||
        (e.code === 'Slash' && !this.isCodeBound('Slash'))
      ) {
        if (this.isLocked) {
          e.preventDefault();
          this.onOpenChat?.(e.code === 'Slash');
        }
      } else if (e.code === this.keybinds.voiceMic) {
        if (!e.repeat) this.onToggleVoiceMic?.();
      } else if (e.code === this.keybinds.voiceSpeaker) {
        if (!e.repeat) this.onToggleVoiceSpeaker?.();
      } else if (e.code === this.keybinds.voiceMode) {
        if (!e.repeat) this.onToggleVoiceMode?.();
      } else if (e.code === this.keybinds.emote) {
        if (!e.repeat) this.onEmote?.('wave');
      } else if (e.code === this.keybinds.tabList) {
        if (this.isLocked) {
          e.preventDefault();
          this.onTabList?.(true);
        }
      } else if (e.code === 'Escape') {
        if (!e.repeat) this.onTogglePause?.();
      }
    });

    this.disposables.listen(window, 'keyup', (ev: Event) => {
      const e = ev as KeyboardEvent;
      this.keys.set(e.code, false);
      if (e.code === this.keybinds.tabList) {
        this.onTabList?.(false);
      }
    });
  }

  private syncFullscreenButtonState() {
    if (!this.touchFullscreenBtnEl && typeof document !== 'undefined') {
      this.touchFullscreenBtnEl = document.getElementById('touch-fullscreen-btn');
    }
    this.touchFullscreenBtnEl?.classList.toggle('active', this.isFullscreenActive());
  }

  private syncRotateButtonState() {
    if (!this.touchRotateBtnEl && typeof document !== 'undefined') {
      this.touchRotateBtnEl = document.getElementById('touch-rotate-btn');
    }
    this.touchRotateBtnEl?.classList.toggle('active', this.isLandscapeLocked);
  }

  public triggerHaptic(ms: number = 10) {
    if (!this.touchEnabled || !this.hapticsEnabled) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch (_) {}
  }

  public isFullscreenActive(): boolean {
    if (typeof document === 'undefined') return false;
    return Boolean(document.fullscreenElement || (document as unknown as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement);
  }

  public async toggleFullscreen(): Promise<{ active: boolean; supported: boolean }> {
    if (typeof document === 'undefined') {
      return { active: false, supported: false };
    }
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const doc = document as Document & {
      webkitExitFullscreen?: () => Promise<void> | void;
      webkitFullscreenEnabled?: boolean;
    };
    const requestFn = docEl?.requestFullscreen || docEl?.webkitRequestFullscreen;
    const exitFn = doc.exitFullscreen || doc.webkitExitFullscreen;
    const supported =
      typeof requestFn === 'function' &&
      (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? true);

    if (!supported) {
      this.syncFullscreenButtonState();
      const res = { active: this.isFullscreenActive(), supported: false };
      this.onFullscreenAttempt?.(res);
      return res;
    }

    try {
      if (this.isFullscreenActive()) {
        if (typeof exitFn === 'function') {
          await exitFn.call(doc);
        }
      } else {
        await requestFn.call(docEl);
      }
      const active = this.isFullscreenActive();
      this.syncFullscreenButtonState();
      const res = { active, supported: true };
      this.onFullscreenAttempt?.(res);
      return res;
    } catch {
      this.syncFullscreenButtonState();
      const res = { active: this.isFullscreenActive(), supported: false };
      this.onFullscreenAttempt?.(res);
      return res;
    }
  }

  public async toggleOrientationLock(): Promise<{ locked: boolean; supported: boolean }> {
    if (typeof screen === 'undefined' || !screen.orientation) {
      this.isLandscapeLocked = false;
      this.orientationPreference = 'auto';
      this.syncRotateButtonState();
      this.onOrientationChange?.(false);
      const res = { locked: false, supported: false };
      this.onOrientationAttempt?.(res);
      return res;
    }

    const orientationAny = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
      unlock?: () => void;
    };

    if (this.isLandscapeLocked) {
      try {
        orientationAny.unlock?.();
      } catch (_) {}
      this.isLandscapeLocked = false;
      this.orientationPreference = 'auto';
      this.syncRotateButtonState();
      this.onOrientationChange?.(false);
      const res = { locked: false, supported: typeof orientationAny.lock === 'function' };
      this.onOrientationAttempt?.(res);
      return res;
    }

    if (typeof orientationAny.lock !== 'function') {
      this.isLandscapeLocked = false;
      this.orientationPreference = 'auto';
      this.syncRotateButtonState();
      this.onOrientationChange?.(false);
      const res = { locked: false, supported: false };
      this.onOrientationAttempt?.(res);
      return res;
    }

    try {
      await orientationAny.lock('landscape');
      this.isLandscapeLocked = true;
      this.orientationPreference = 'landscape';
      this.syncRotateButtonState();
      this.onOrientationChange?.(true);
      const res = { locked: true, supported: true };
      this.onOrientationAttempt?.(res);
      return res;
    } catch {
      this.isLandscapeLocked = false;
      this.orientationPreference = 'auto';
      this.syncRotateButtonState();
      this.onOrientationChange?.(false);
      const res = { locked: false, supported: false };
      this.onOrientationAttempt?.(res);
      return res;
    }
  }

  private resetJoystickState() {
    this.joystickTouchId = null;
    this.moveAxisX = 0;
    this.moveAxisY = 0;
    this.virtualSprint = this.virtualSprintLock;
    if (typeof document === 'undefined') return;
    const zone = this.joystickZoneEl ?? (this.joystickZoneEl = document.getElementById('touch-joystick-zone'));
    const knob = this.joystickKnobEl ?? (this.joystickKnobEl = document.getElementById('touch-joystick-knob'));
    zone?.classList.remove('active');
    if (knob) {
      knob.classList.remove('pressed');
      knob.style.transition = 'translate 0.12s ease-out, transform 0.12s ease-out';
      knob.style.translate = '0px 0px';
    }
  }

  private resetAllTouchStates() {
    if (this.touchHoldTimer !== null) {
      clearTimeout(this.touchHoldTimer);
      this.touchHoldTimer = null;
    }
    this.activeTouchId = null;
    this.isTouchDragging = false;
    this.touchHoldTriggered = false;
    this.isPinching = false;
    this.lastPinchDist = 0;
    this.resetJoystickState();
  }

  public clearSneak() {
    this.virtualSneak = false;
    if (typeof document !== 'undefined') {
      document.getElementById('touch-btn-sneak')?.classList.remove('pressed');
    }
  }

  public setCreativeModeUi(creative: boolean) {
    if (typeof document === 'undefined') return;
    const flyBtn = document.getElementById('touch-fly-btn');
    if (flyBtn) {
      if (creative) {
        flyBtn.classList.remove('hidden');
      } else {
        flyBtn.classList.add('hidden');
        flyBtn.classList.remove('active');
        flyBtn.textContent = 'FLY';
      }
    }
  }

  public setFlightUiState(flying: boolean) {
    const changed = this.flightUiActive !== flying;
    this.flightUiActive = flying;
    if (!flying && changed) {
      this.clearSneak();
    }
    if (typeof document === 'undefined') return;
    const flyBtn = document.getElementById('touch-fly-btn');
    if (flyBtn) {
      flyBtn.textContent = flying ? 'LAND' : 'FLY';
      flyBtn.classList.toggle('active', flying);
    }
    const jumpBtn = document.getElementById('touch-btn-jump');
    if (jumpBtn) {
      const targetText = flying ? 'UP' : 'JUMP';
      if (jumpBtn.textContent !== targetText) jumpBtn.textContent = targetText;
      jumpBtn.classList.toggle('flight-mode', flying);
    }
    const sneakBtn = document.getElementById('touch-btn-sneak');
    if (sneakBtn) {
      const targetText = flying ? 'DOWN' : 'SNEAK';
      if (sneakBtn.textContent !== targetText) sneakBtn.textContent = targetText;
      sneakBtn.classList.toggle('flight-mode', flying);
    }
  }

  public resetTransientInputs() {
    this.keys.clear();
    this.gamepadActionsDown.clear();
    this.prevGamepadButtons.length = 0;
    this.gamepadAxisActive = false;
    this.gamepadRightTriggerDown = false;
    this.gamepadLeftTriggerDown = false;
    this.lastGamepadATime = 0;
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
    this.virtualSneak = false;
    this.resetAllTouchStates();
    if (typeof document !== 'undefined') {
      for (const id of [
        'touch-btn-jump',
        'touch-btn-sneak',
        'touch-btn-mine',
        'touch-btn-place',
        'touch-drop-btn',
        'touch-fly-btn',
        'touch-btn-up',
        'touch-btn-down',
        'touch-btn-left',
        'touch-btn-right'
      ]) {
        document.getElementById(id)?.classList.remove('pressed');
      }
    }
  }

  public syncTouchActiveClass(): boolean {
    const active =
      this.touchMode === 'on'
        ? true
        : this.touchMode === 'off'
          ? false
          : isEligibleMobileDevice();
    this.touchEnabled = active;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('has-touch', active);
    }
    return active;
  }

  private initTouchListeners() {
    this.syncTouchActiveClass();

    const coarseQuery = window.matchMedia?.('(pointer: coarse)');
    if (coarseQuery) {
      const onPointerChange = () => {
        this.syncTouchActiveClass();
      };
      if (typeof coarseQuery.addEventListener === 'function') {
        this.disposables.listen(coarseQuery as unknown as { addEventListener: any; removeEventListener: any }, 'change', onPointerChange);
      } else if (typeof coarseQuery.addListener === 'function') {
        coarseQuery.addListener(onPointerChange);
        this.disposables.add(() => coarseQuery.removeListener?.(onPointerChange));
      }
    }

    const findCanvasTouchById = (touches: TouchList, id: number): Touch | null => {
      for (let i = 0; i < touches.length; i++) {
        if (touches[i].identifier === id) {
          return touches[i];
        }
      }
      return null;
    };

    this.disposables.listen(this.canvas, 'touchstart', (ev: Event) => {
      const e = ev as TouchEvent;
      if (!this.touchEnabled) return;

      // Ignore touches originating inside cached virtual pads or corner controls
      const targetNode = e.target as Node | null;
      if (
        targetNode &&
        (this.actionPadEl?.contains(targetNode) ||
          this.touchCornerActionsEl?.contains(targetNode) ||
          this.joystickZoneEl?.contains(targetNode))
      ) {
        return;
      }

      // If a modal or title screen is open, do not intercept
      if (this.titleScreenEl && !this.titleScreenEl.classList.contains('hidden')) {
        return;
      }
      if (document.querySelector('.screen-modal:not(.hidden)')) {
        return;
      }
      e.preventDefault();

      // Only count touches that actually started on the canvas and are not the joystick touch
      const canvasTouches: Touch[] = [];
      for (let i = 0; i < e.targetTouches.length; i++) {
        const t = e.targetTouches[i];
        if (t.target === this.canvas && t.identifier !== this.joystickTouchId) {
          canvasTouches.push(t);
        }
      }

      // 3-finger tap = Pause game
      if (canvasTouches.length === 3) {
        this.onTogglePause?.();
        return;
      }

      // 2-finger pinch zoom
      if (canvasTouches.length === 2 && this.touchPinchZoom) {
        if (this.touchHoldTimer !== null) {
          clearTimeout(this.touchHoldTimer);
          this.touchHoldTimer = null;
        }
        if (this.mouseLeftDown) this.mouseLeftDown = false;
        if (this.mouseRightDown) {
          this.mouseRightDown = false;
          this.onRightClickUp?.();
        }
        this.isPinching = true;
        const t0 = canvasTouches[0];
        const t1 = canvasTouches[1];
        this.lastPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        return;
      }

      if (this.activeTouchId === null && canvasTouches.length >= 1) {
        let touch: Touch | null = null;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.target === this.canvas && t.identifier !== this.joystickTouchId) {
            touch = t;
            break;
          }
        }
        if (!touch) touch = canvasTouches[0];

        this.activeTouchId = touch.identifier;
        this.touchStartX = touch.clientX;
        this.touchStartY = touch.clientY;
        this.lastTouchX = touch.clientX;
        this.lastTouchY = touch.clientY;
        this.touchStartTime = performance.now();
        this.isTouchDragging = false;
        this.touchHoldTriggered = false;

        if (this.touchHoldTimer !== null) {
          clearTimeout(this.touchHoldTimer);
        }

        // Long press / Hold timer for mining/breaking block (~260ms)
        this.touchHoldTimer = window.setTimeout(() => {
          if (!this.isTouchDragging && this.activeTouchId !== null) {
            this.touchHoldTriggered = true;
            if (this.touchTapMode === 'place') {
              this.mouseLeftDown = true;
              this.onLeftClick?.();
            } else {
              this.mouseRightDown = true;
              this.onRightClick?.();
            }
            this.triggerHaptic(25);
          }
        }, 260);
      }
    }, { passive: false });

    this.disposables.listen(this.canvas, 'touchmove', (ev: Event) => {
      const e = ev as TouchEvent;
      if (!this.touchEnabled) return;
      e.preventDefault();

      // Multi-finger pinch zoom
      if (this.isPinching && this.touchPinchZoom) {
        const canvasTouches: Touch[] = [];
        for (let i = 0; i < e.targetTouches.length; i++) {
          const t = e.targetTouches[i];
          if (t.target === this.canvas && t.identifier !== this.joystickTouchId) {
            canvasTouches.push(t);
          }
        }
        if (canvasTouches.length >= 2) {
          const t0 = canvasTouches[0];
          const t1 = canvasTouches[1];
          const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          const diff = dist - this.lastPinchDist;
          if (Math.abs(diff) > 12) {
            // Pinch out = zoom in (delta < 0), pinch in = zoom out (delta > 0)
            const zoomDelta = diff > 0 ? -1 : 1;
            this.onZoom?.(zoomDelta);
            this.lastPinchDist = dist;
          }
          return;
        }
      }

      // Single-finger look & orbit with gentle delta clamping and smooth response curve
      if (this.activeTouchId !== null) {
        const touch = findCanvasTouchById(e.targetTouches, this.activeTouchId);
        if (!touch) return;

        const rawDx = touch.clientX - this.lastTouchX;
        const rawDy = touch.clientY - this.lastTouchY;
        const travel = Math.hypot(touch.clientX - this.touchStartX, touch.clientY - this.touchStartY);

        if (travel > 8) {
          this.isTouchDragging = true;
          if (!this.touchHoldTriggered && this.touchHoldTimer !== null) {
            clearTimeout(this.touchHoldTimer);
            this.touchHoldTimer = null;
          }
        }

        // Clamp outlier jumps from finger liftoff / multi-touch handoff
        const clampedDx = Math.max(-72, Math.min(72, rawDx));
        const clampedDy = Math.max(-72, Math.min(72, rawDy));
        const shapeDelta = (d: number) => {
          const abs = Math.abs(d);
          if (abs < 0.01) return 0;
          const norm = Math.min(1, abs / 48);
          const gain = abs < 5 ? 0.72 : 0.72 + Math.pow(norm, 1.35) * 0.83;
          return d * gain;
        };

        const sens = this.touchSensitivity * 1.45;
        this.mouseLook.dx += shapeDelta(clampedDx) * sens;
        this.mouseLook.dy += (this.touchInvertPitch ? -shapeDelta(clampedDy) : shapeDelta(clampedDy)) * sens;

        this.lastTouchX = touch.clientX;
        this.lastTouchY = touch.clientY;
      }
    }, { passive: false });

    const handleTouchEnd = (ev: Event) => {
      const e = ev as TouchEvent;
      if (this.isPinching) {
        let remainingCanvasTouches = 0;
        for (let i = 0; i < e.targetTouches.length; i++) {
          const t = e.targetTouches[i];
          if (t.target === this.canvas && t.identifier !== this.joystickTouchId) {
            remainingCanvasTouches++;
          }
        }
        if (remainingCanvasTouches < 2) {
          this.isPinching = false;
          this.lastPinchDist = 0;
        }
      }

      if (this.activeTouchId === null) return;
      const endedTrackedTouch = findCanvasTouchById(e.changedTouches, this.activeTouchId);
      if (!endedTrackedTouch) return;

      if (this.touchHoldTimer !== null) {
        clearTimeout(this.touchHoldTimer);
        this.touchHoldTimer = null;
      }

      if (this.touchHoldTriggered) {
        if (this.mouseLeftDown) {
          this.mouseLeftDown = false;
        }
        if (this.mouseRightDown) {
          this.mouseRightDown = false;
          this.onRightClickUp?.();
        }
      } else if (!this.isTouchDragging && (performance.now() - this.touchStartTime < 300)) {
        // Quick tap: place or interact
        if (this.touchTapMode === 'place') {
          this.onRightClick?.();
          this.onRightClickUp?.();
        } else {
          this.onLeftClick?.();
        }
      }

      this.activeTouchId = null;
      this.isTouchDragging = false;
      this.touchHoldTriggered = false;
    };

    this.disposables.listen(this.canvas, 'touchend', handleTouchEnd, { passive: false });
    this.disposables.listen(this.canvas, 'touchcancel', handleTouchEnd, { passive: false });
  }

  private initTouchJoystick() {
    const zone = this.joystickZoneEl ?? (this.joystickZoneEl = document.getElementById('touch-joystick-zone'));
    const knob = this.joystickKnobEl ?? (this.joystickKnobEl = document.getElementById('touch-joystick-knob'));
    if (!zone) return;

    const maxRadius = 46;
    const deadzone = 0.15;

    const updateFromTouch = (touch: Touch) => {
      let dx = touch.clientX - this.joystickOriginX;
      let dy = touch.clientY - this.joystickOriginY;
      const dist = Math.hypot(dx, dy);

      if (dist > maxRadius && dist > 0) {
        const scale = maxRadius / dist;
        dx *= scale;
        dy *= scale;
      }

      if (knob) {
        knob.style.transition = 'none';
        knob.style.translate = `${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
      }

      const normX = dx / maxRadius;
      const normY = -dy / maxRadius; // Up on screen = +1 forward
      const mag = Math.min(1, Math.hypot(normX, normY));

      if (mag < deadzone) {
        this.moveAxisX = 0;
        this.moveAxisY = 0;
        this.virtualSprint = this.virtualSprintLock;
      } else {
        const scaledMag = (mag - deadzone) / (1 - deadzone);
        const dirX = normX / mag;
        const dirY = normY / mag;
        this.moveAxisX = Math.max(-1, Math.min(1, dirX * scaledMag));
        this.moveAxisY = Math.max(-1, Math.min(1, dirY * scaledMag));
        this.virtualSprint = this.virtualSprintLock || (mag > 0.85 && this.moveAxisY > 0.45);
      }
    };

    const findTouch = (touches: TouchList, id: number): Touch | null => {
      for (let i = 0; i < touches.length; i++) {
        if (touches[i].identifier === id) return touches[i];
      }
      return null;
    };

    this.disposables.listen(zone, 'touchstart', (ev: Event) => {
      const e = ev as TouchEvent;
      if (!this.touchEnabled) return;
      e.preventDefault();
      e.stopPropagation();

      if (this.joystickTouchId !== null) return;
      const touch = e.changedTouches[0];
      if (!touch) return;

      this.joystickTouchId = touch.identifier;
      const rect = zone.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.width <= 180 && rect.height <= 180) {
        this.joystickOriginX = rect.left + rect.width / 2;
        this.joystickOriginY = rect.top + rect.height / 2;
      } else {
        this.joystickOriginX = touch.clientX;
        this.joystickOriginY = touch.clientY;
      }

      zone.classList.add('active');
      knob?.classList.add('pressed');
      updateFromTouch(touch);
    }, { passive: false });

    this.disposables.listen(zone, 'touchmove', (ev: Event) => {
      const e = ev as TouchEvent;
      if (this.joystickTouchId === null) return;
      e.preventDefault();
      e.stopPropagation();

      const touch = findTouch(e.touches, this.joystickTouchId) || findTouch(e.changedTouches, this.joystickTouchId);
      if (touch) {
        updateFromTouch(touch);
      }
    }, { passive: false });

    const releaseJoystick = (ev: Event) => {
      const e = ev as TouchEvent;
      if (this.joystickTouchId === null) return;
      const ended = findTouch(e.changedTouches, this.joystickTouchId);
      if (!ended) return;

      e.preventDefault();
      e.stopPropagation();
      this.resetJoystickState();
    };

    this.disposables.listen(zone, 'touchend', releaseJoystick, { passive: false });
    this.disposables.listen(zone, 'touchcancel', releaseJoystick, { passive: false });
  }

  private initTouchDpad() {
    this.initTouchJoystick();

    const bindBtn = (id: string, code: string) => {
      const btn = document.getElementById(id);
      if (!btn) return;

      this.disposables.listen(btn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.keys.set(code, true);
        btn.classList.add('pressed');
        this.triggerHaptic(10);
        if (code === 'Space') {
          const now = performance.now();
          if (now - this.lastSpaceTime < 350) {
            this.onToggleFly?.('double_space');
            this.lastSpaceTime = 0;
          } else {
            this.lastSpaceTime = now;
          }
        }
      }, { passive: false });

      const release = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.keys.set(code, false);
        btn.classList.remove('pressed');
      };
      this.disposables.listen(btn, 'touchend', release, { passive: false });
      this.disposables.listen(btn, 'touchcancel', release, { passive: false });
    };

    // Legacy optional D-Pad fallback
    bindBtn('touch-btn-up', 'KeyW');
    bindBtn('touch-btn-left', 'KeyA');
    bindBtn('touch-btn-down', 'KeyS');
    bindBtn('touch-btn-right', 'KeyD');

    // Right-side thumb action buttons
    bindBtn('touch-btn-jump', 'Space');

    const mineBtn = document.getElementById('touch-btn-mine');
    if (mineBtn) {
      this.disposables.listen(mineBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.mouseLeftDown = true;
        this.onLeftClick?.();
        mineBtn.classList.add('pressed');
        this.triggerHaptic(12);
      }, { passive: false });

      const releaseMine = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.mouseLeftDown = false;
        mineBtn.classList.remove('pressed');
      };
      this.disposables.listen(mineBtn, 'touchend', releaseMine, { passive: false });
      this.disposables.listen(mineBtn, 'touchcancel', releaseMine, { passive: false });
    }

    const placeBtn = document.getElementById('touch-btn-place');
    if (placeBtn) {
      this.disposables.listen(placeBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.mouseRightDown = true;
        this.onRightClick?.();
        placeBtn.classList.add('pressed');
        this.triggerHaptic(10);
      }, { passive: false });

      const releasePlace = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        this.mouseRightDown = false;
        this.onRightClickUp?.();
        placeBtn.classList.remove('pressed');
      };
      this.disposables.listen(placeBtn, 'touchend', releasePlace, { passive: false });
      this.disposables.listen(placeBtn, 'touchcancel', releasePlace, { passive: false });
    }

    const sneakBtn = document.getElementById('touch-btn-sneak');
    if (sneakBtn) {
      this.disposables.listen(sneakBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.flightUiActive) {
          // Hold-to-descend while flying so player doesn't get stuck plummeting
          this.virtualSneak = true;
          sneakBtn.classList.add('pressed');
        } else {
          // Tap-to-toggle sneak while walking/climbing
          this.virtualSneak = !this.virtualSneak;
          sneakBtn.classList.toggle('pressed', this.virtualSneak);
        }
        this.triggerHaptic(10);
      }, { passive: false });

      const releaseSneak = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.flightUiActive) {
          this.virtualSneak = false;
          sneakBtn.classList.remove('pressed');
        }
      };
      this.disposables.listen(sneakBtn, 'touchend', releaseSneak, { passive: false });
      this.disposables.listen(sneakBtn, 'touchcancel', releaseSneak, { passive: false });
    }

    // Touch Sprint Lock button
    const sprintBtn = this.touchSprintBtnEl ?? (this.touchSprintBtnEl = document.getElementById('touch-sprint-btn'));
    if (sprintBtn) {
      let lastSprintTouchTs = 0;
      const toggleSprint = () => {
        this.virtualSprintLock = !this.virtualSprintLock;
        this.virtualSprint = this.virtualSprintLock || (this.moveAxisY > 0.45 && Math.hypot(this.moveAxisX, this.moveAxisY) > 0.85);
        sprintBtn.classList.toggle('active', this.virtualSprintLock);
        this.triggerHaptic(12);
      };

      this.disposables.listen(sprintBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        lastSprintTouchTs = performance.now();
        toggleSprint();
      }, { passive: false });

      this.disposables.listen(sprintBtn, 'click', (e: Event) => {
        e.stopPropagation();
        if (performance.now() - lastSprintTouchTs < 400) return;
        toggleSprint();
      });
    }

    // Touch Drop Item button
    const dropBtn = document.getElementById('touch-drop-btn');
    if (dropBtn) {
      let lastDropTouchTs = 0;
      const triggerDrop = () => {
        this.triggerHaptic(12);
        this.onDropItem?.();
      };

      this.disposables.listen(dropBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        lastDropTouchTs = performance.now();
        dropBtn.classList.add('pressed');
        triggerDrop();
      }, { passive: false });

      const releaseDrop = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        dropBtn.classList.remove('pressed');
      };
      this.disposables.listen(dropBtn, 'touchend', releaseDrop, { passive: false });
      this.disposables.listen(dropBtn, 'touchcancel', releaseDrop, { passive: false });

      this.disposables.listen(dropBtn, 'click', (e: Event) => {
        e.stopPropagation();
        if (performance.now() - lastDropTouchTs < 400) return;
        triggerDrop();
      });
    }

    // Touch Creative Flight toggle button
    const flyBtn = document.getElementById('touch-fly-btn');
    if (flyBtn) {
      let lastFlyTouchTs = 0;
      const triggerFly = () => {
        this.triggerHaptic(12);
        this.onToggleFly?.('key');
      };

      this.disposables.listen(flyBtn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        lastFlyTouchTs = performance.now();
        flyBtn.classList.add('pressed');
        triggerFly();
      }, { passive: false });

      const releaseFly = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        flyBtn.classList.remove('pressed');
      };
      this.disposables.listen(flyBtn, 'touchend', releaseFly, { passive: false });
      this.disposables.listen(flyBtn, 'touchcancel', releaseFly, { passive: false });

      this.disposables.listen(flyBtn, 'click', (e: Event) => {
        e.stopPropagation();
        if (performance.now() - lastFlyTouchTs < 400) return;
        triggerFly();
      });
    }

    // Corner / HUD touch action buttons
    const bindCornerBtn = (id: string, getAction: () => (() => void) | undefined) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      let lastTouchTs = 0;

      this.disposables.listen(btn, 'touchstart', (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        lastTouchTs = performance.now();
        this.triggerHaptic(10);
        getAction()?.();
      }, { passive: false });

      this.disposables.listen(btn, 'click', (e: Event) => {
        e.stopPropagation();
        if (performance.now() - lastTouchTs < 400) return;
        getAction()?.();
      });
    };

    bindCornerBtn('touch-btn-pause', () => this.onTogglePause);
    bindCornerBtn('touch-btn-view', () => this.onTogglePerspective);
    bindCornerBtn('touch-btn-inv', () => this.onToggleInventory);
    bindCornerBtn('touch-btn-chat', () => this.onOpenChat);
    bindCornerBtn('touch-fullscreen-btn', () => () => { void this.toggleFullscreen(); });
    bindCornerBtn('touch-rotate-btn', () => () => { void this.toggleOrientationLock(); });

    this.syncFullscreenButtonState();
    this.syncRotateButtonState();
  }

  public setTouchMode(mode: TouchControlMode) {
    this.touchMode = mode;
    this.syncTouchActiveClass();
    if (!this.touchEnabled) {
      this.virtualSprintLock = false;
      this.virtualSneak = false;
      this.touchSprintBtnEl?.classList.remove('active');
      this.resetAllTouchStates();
    }
  }

  public setTouchEnabled(enabled: boolean) {
    this.setTouchMode(enabled ? 'on' : 'off');
  }

  public setTouchSensitivity(multiplier: number) {
    this.touchSensitivity = multiplier;
  }

  public setTouchHaptics(enabled: boolean) {
    this.hapticsEnabled = enabled;
  }

  public setTouchInvertPitch(invert: boolean) {
    this.touchInvertPitch = invert;
  }

  public setTouchTapMode(mode: 'place' | 'mine') {
    this.touchTapMode = mode;
  }

  public setTouchPinchZoom(enabled: boolean) {
    this.touchPinchZoom = enabled;
  }

  public lockPointer() {
    if (this.touchEnabled) return;
    if (this.canLockPointer && !this.canLockPointer()) return;
    const nonce = ++this.pointerLockNonce;
    try {
      const res = this.canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (res && typeof res.then === 'function') {
        res.then(
          () => {
            if (nonce !== this.pointerLockNonce || (this.canLockPointer && !this.canLockPointer())) {
              this.unlockPointer();
            }
          },
          () => {}
        );
      }
    } catch (_) {}
  }

  public unlockPointer() {
    this.pointerLockNonce++;
    this.isLocked = false;
    if (typeof document !== 'undefined' && document.exitPointerLock) {
      try {
        document.exitPointerLock();
      } catch (_) {}
    }
  }

  public setKeybinds(next: Partial<KeybindMap> | Record<string, unknown>): void {
    this.keybinds = sanitizeKeybinds(next);
  }

  private isCodeBound(code: string): boolean {
    for (const action of Object.keys(this.keybinds) as KeybindAction[]) {
      if (this.keybinds[action] === code) return true;
    }
    return false;
  }

  public isActionDown(action: KeybindAction): boolean {
    if (this.gamepadActionsDown.has(action)) return true;
    if (this.isKeyDown(this.keybinds[action])) return true;
    if (action === 'sneak' && this.keybinds.sneak === 'ShiftLeft' && this.isKeyDown('ShiftRight')) {
      return true;
    }
    if (action === 'sprint' && this.keybinds.sprint === 'ControlLeft' && this.isKeyDown('ControlRight')) {
      return true;
    }
    if (action === 'camera' && this.keybinds.camera === 'KeyC' && this.isKeyDown('F5')) {
      return true;
    }
    return false;
  }

  public pollGamepad(dt: number, gamepadsOverride?: ReadonlyArray<Gamepad | null>): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const list =
      gamepadsOverride ??
      (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
        ? navigator.getGamepads()
        : []);

    let gp: Gamepad | null = null;
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const candidate = list[i];
        if (candidate && candidate.connected !== false) {
          gp = candidate;
          break;
        }
      }
    }

    if (!gp) {
      if (this.joystickTouchId === null && this.gamepadAxisActive) {
        this.moveAxisX = 0;
        this.moveAxisY = 0;
      }
      this.gamepadAxisActive = false;
      this.gamepadActionsDown.clear();
      this.prevGamepadButtons.length = 0;
      if (this.gamepadRightTriggerDown) {
        this.gamepadRightTriggerDown = false;
        this.mouseLeftDown = false;
      }
      if (this.gamepadLeftTriggerDown) {
        this.gamepadLeftTriggerDown = false;
        this.mouseRightDown = false;
        this.onRightClickUp?.();
      }
      return;
    }

    const dz = (val: number, deadzone = 0.18): number => {
      if (!Number.isFinite(val) || Math.abs(val) < deadzone) return 0;
      return Math.sign(val) * ((Math.abs(val) - deadzone) / (1 - deadzone));
    };

    const lx = dz(gp.axes?.[0] ?? 0);
    const ly = dz(-(gp.axes?.[1] ?? 0));
    if (this.joystickTouchId === null) {
      if (lx !== 0 || ly !== 0) {
        this.moveAxisX = lx;
        this.moveAxisY = ly;
        this.gamepadAxisActive = true;
      } else if (this.gamepadAxisActive) {
        this.moveAxisX = 0;
        this.moveAxisY = 0;
        this.gamepadAxisActive = false;
      }
    }

    const rx = dz(gp.axes?.[2] ?? 0);
    const ry = dz(gp.axes?.[3] ?? 0);
    if (rx !== 0 || ry !== 0) {
      this.mouseLook.dx += rx * safeDt * 420;
      this.mouseLook.dy += (this.touchInvertPitch ? -ry : ry) * safeDt * 420;
    }

    const btnDown = (idx: number): boolean => {
      const b = gp!.buttons?.[idx];
      return Boolean(b && (b.pressed || (typeof b.value === 'number' && b.value > 0.5)));
    };
    const wasBtnDown = (idx: number): boolean => this.prevGamepadButtons[idx] === true;

    const aDown = btnDown(0);
    const bDown = btnDown(1);
    const xDown = btnDown(2);
    const yDown = btnDown(3);
    const lbDown = btnDown(4);
    const rbDown = btnDown(5);
    const ltDown = btnDown(6);
    const rtDown = btnDown(7);
    const backDown = btnDown(8);
    const startDown = btnDown(9);
    const l3Down = btnDown(10);
    const r3Down = btnDown(11);

    if (aDown) this.gamepadActionsDown.add('jump');
    else this.gamepadActionsDown.delete('jump');

    if (bDown) this.gamepadActionsDown.add('sneak');
    else this.gamepadActionsDown.delete('sneak');

    if (l3Down) this.gamepadActionsDown.add('sprint');
    else this.gamepadActionsDown.delete('sprint');

    if (aDown && !wasBtnDown(0)) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - this.lastGamepadATime < 300) {
        this.onToggleFly?.('double_space');
        this.lastGamepadATime = 0;
      } else {
        this.lastGamepadATime = now;
      }
    }

    if (xDown && !wasBtnDown(2)) this.onDropItem?.();
    if (yDown && !wasBtnDown(3)) this.onToggleInventory?.();
    if (lbDown && !wasBtnDown(4)) {
      if (this.onSlotCycle) this.onSlotCycle(-1);
      else this.onSlotSelect?.(-1);
    }
    if (rbDown && !wasBtnDown(5)) {
      if (this.onSlotCycle) this.onSlotCycle(1);
      else this.onSlotSelect?.(9);
    }
    if (startDown && !wasBtnDown(9)) this.onTogglePause?.();
    if ((backDown && !wasBtnDown(8)) || (r3Down && !wasBtnDown(11))) {
      this.onTogglePerspective?.();
    }

    if (rtDown && !wasBtnDown(7)) {
      this.gamepadRightTriggerDown = true;
      this.mouseLeftDown = true;
      this.onLeftClick?.();
    } else if (!rtDown && this.gamepadRightTriggerDown) {
      this.gamepadRightTriggerDown = false;
      this.mouseLeftDown = false;
    }

    if (ltDown && !wasBtnDown(6)) {
      this.gamepadLeftTriggerDown = true;
      this.mouseRightDown = true;
      this.onRightClick?.();
    } else if (!ltDown && this.gamepadLeftTriggerDown) {
      this.gamepadLeftTriggerDown = false;
      this.mouseRightDown = false;
      this.onRightClickUp?.();
    }

    const total = Math.max(12, gp.buttons?.length ?? 0);
    for (let i = 0; i < total; i++) {
      this.prevGamepadButtons[i] = btnDown(i);
    }
  }

  public isKeyDown(code: string): boolean {
    return this.keys.get(code) === true;
  }

  public consumeMouseLook(): { dx: number; dy: number } {
    this.lookDeltaResult.dx = this.mouseLook.dx;
    this.lookDeltaResult.dy = this.mouseLook.dy;
    this.mouseLook.dx = 0;
    this.mouseLook.dy = 0;
    return this.lookDeltaResult;
  }
}
