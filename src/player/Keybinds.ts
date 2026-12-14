export type KeybindAction =
  | 'moveForward'
  | 'moveBack'
  | 'moveLeft'
  | 'moveRight'
  | 'jump'
  | 'sneak'
  | 'sprint'
  | 'inventory'
  | 'fly'
  | 'drop'
  | 'chat'
  | 'emote'
  | 'camera'
  | 'voiceMic'
  | 'voiceSpeaker'
  | 'voiceMode'
  | 'hud'
  | 'screenshot'
  | 'debug'
  | 'tabList';

export type KeybindMap = Record<KeybindAction, string>;

export const DEFAULT_KEYBINDS: KeybindMap = {
  moveForward: 'KeyW',
  moveBack: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  jump: 'Space',
  sneak: 'ShiftLeft',
  sprint: 'ControlLeft',
  inventory: 'KeyE',
  fly: 'KeyF',
  drop: 'KeyQ',
  chat: 'KeyT',
  emote: 'KeyG',
  camera: 'KeyC',
  voiceMic: 'KeyV',
  voiceSpeaker: 'KeyM',
  voiceMode: 'KeyB',
  hud: 'F1',
  screenshot: 'F2',
  debug: 'F3',
  tabList: 'Tab',
};

export const KEYBIND_ACTIONS = Object.keys(DEFAULT_KEYBINDS) as KeybindAction[];

export const KEYBIND_LABELS: Record<KeybindAction, string> = {
  moveForward: 'Walk Forward',
  moveBack: 'Walk Backward',
  moveLeft: 'Strafe Left',
  moveRight: 'Strafe Right',
  jump: 'Jump / Fly Up',
  sneak: 'Sneak / Fly Down',
  sprint: 'Sprint',
  inventory: 'Inventory / Crafting',
  fly: 'Toggle Creative Fly',
  drop: 'Drop Held Item',
  chat: 'Open Chat',
  emote: 'Emote (Wave)',
  camera: 'Camera Perspective',
  voiceMic: 'Voice Mic Mute',
  voiceSpeaker: 'Voice Speaker Mute',
  voiceMode: 'Voice PTT / Open',
  hud: 'Toggle HUD (Photo)',
  screenshot: 'Take Screenshot',
  debug: 'Performance Overlay',
  tabList: 'Player List',
};

const VALID_KEY_CODE_RE = /^[A-Za-z0-9_]{1,32}$/;

export function isValidKeyCode(code: unknown): code is string {
  return typeof code === 'string' && VALID_KEY_CODE_RE.test(code) && code !== 'Escape';
}

export function formatKeyCode(code: string): string {
  if (!code) return 'Unbound';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  const aliases: Record<string, string> = {
    Space: 'Space',
    ShiftLeft: 'L Shift',
    ShiftRight: 'R Shift',
    ControlLeft: 'L Ctrl',
    ControlRight: 'R Ctrl',
    AltLeft: 'L Alt',
    AltRight: 'R Alt',
    Tab: 'Tab',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Backquote: '`',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Minus: '-',
    Equal: '=',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
  };
  return aliases[code] ?? code;
}

export function sanitizeKeybinds(raw: unknown): KeybindMap {
  const result: KeybindMap = { ...DEFAULT_KEYBINDS };
  if (!raw || typeof raw !== 'object') {
    return result;
  }

  const record = raw as Record<string, unknown>;
  const claimed = new Set<string>();

  for (const action of KEYBIND_ACTIONS) {
    const candidate = record[action];
    if (isValidKeyCode(candidate) && !claimed.has(candidate)) {
      result[action] = candidate;
      claimed.add(candidate);
    } else if (!claimed.has(DEFAULT_KEYBINDS[action])) {
      result[action] = DEFAULT_KEYBINDS[action];
      claimed.add(DEFAULT_KEYBINDS[action]);
    }
  }

  // Ensure no duplicate codes remain if a later action's default was taken earlier
  const used = new Set<string>();
  const fallbacks = Object.values(DEFAULT_KEYBINDS);
  for (const action of KEYBIND_ACTIONS) {
    if (!used.has(result[action])) {
      used.add(result[action]);
    } else {
      const replacement = fallbacks.find((code) => !used.has(code));
      if (replacement) {
        result[action] = replacement;
        used.add(replacement);
      }
    }
  }

  return result;
}

export function rebindAction(
  current: KeybindMap,
  action: KeybindAction,
  nextCode: string,
): KeybindMap {
  const next: KeybindMap = { ...current };
  if (!isValidKeyCode(nextCode)) {
    return next;
  }

  const prevCode = next[action];
  if (prevCode === nextCode) {
    return next;
  }

  for (const otherAction of KEYBIND_ACTIONS) {
    if (otherAction !== action && next[otherAction] === nextCode) {
      next[otherAction] = prevCode;
      break;
    }
  }

  next[action] = nextCode;
  return next;
}
