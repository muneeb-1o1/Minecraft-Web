import { Player } from '../player/Player';
import { Inventory, ItemStack } from './Inventory';
import { DayNightCycle } from './DayNightCycle';
import {
  Block,
  BLOCK_DEFS,
  ITEM_DEFS,
  EnchantmentType,
  ItemEnchantment,
  getItemName
} from '../world/BlockTypes';
import { WeatherSystem } from './WeatherSystem';
import { BatchBlockEdit } from '../world/World';
import { TerrainGenerator } from '../world/TerrainGenerator';
import type { WorkerDimension } from '../world/ChunkWorker';

export const MAX_BUILDER_VOLUME = 4096;
export const MAX_UNDO_HISTORY = 16;

const MC_COLOR_MAP: Record<string, string> = {
  '0': '#000000',
  '1': '#0000aa',
  '2': '#00aa00',
  '3': '#00aaaa',
  '4': '#aa0000',
  '5': '#aa00aa',
  '6': '#ffaa00',
  '7': '#aaaaaa',
  '8': '#555555',
  '9': '#5555ff',
  'a': '#55ff55',
  'b': '#55ffff',
  'c': '#ff5555',
  'd': '#ff55ff',
  'e': '#ffff55',
  'f': '#ffffff'
};

const COMMAND_LIST = [
  '/gamemode',
  '/time',
  '/tp',
  '/give',
  '/setblock',
  '/fill',
  '/clone',
  '/undo',
  '/seed',
  '/weather',
  '/enchant',
  '/pvp',
  '/kick',
  '/list',
  '/kill',
  '/help'
];

const ENCHANTMENT_TYPES: EnchantmentType[] = [
  'efficiency',
  'sharpness',
  'unbreaking',
  'protection',
  'power',
  'fortune',
  'fire_aspect'
];

export class Chat {
  public player: Player;
  public inventory: Inventory;
  public dayNight: DayNightCycle;
  public weatherSystem?: WeatherSystem;

  public localPlayerName: string = 'Player';
  public onBroadcastChat?: (text: string) => void;
  public onBuilderBlockBatch?: (dim: WorkerDimension, edits: BatchBlockEdit[]) => void;
  public undoStack: BatchBlockEdit[][] = [];
  public canExecuteWorldCommand?: () => boolean;

  public executeCommand(raw: string): void {
    const trimmed = raw.trim();
    if (!trimmed) return;
    this.handleCommand(trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
  }
  public onTimeWeatherChanged?: () => void;
  public onTeleportToPlayer?: (targetName: string) => { x: number; y: number; z: number } | null;
  public onKickPlayer?: (targetName: string) => boolean;
  public onTogglePvp?: (enabled: boolean) => boolean;
  public onListPlayers?: () => string;

  private containerEl: HTMLElement | null = null;
  private messagesEl: HTMLElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  public isOpen: boolean = false;

  private commandHistory: string[] = [];
  private historyIndex: number = -1;
  private historyDraft: string = '';

  constructor(player: Player, inventory: Inventory, dayNight: DayNightCycle) {
    this.player = player;
    this.inventory = inventory;
    this.dayNight = dayNight;

    if (typeof document !== 'undefined') {
      this.containerEl = document.getElementById('chat-container');
      this.messagesEl = document.getElementById('chat-messages');
      this.inputEl = document.getElementById('chat-input') as HTMLInputElement | null;
      this.initEvents();
    }
  }

  private normalizeName(raw: string): string {
    return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  private getAllItemSlugCandidates(): { slug: string; id: number }[] {
    const entries: { slug: string; id: number }[] = [];
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (Number.isNaN(id) || id === Block.AIR || !def?.name) continue;
      entries.push({
        slug: def.name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, ''),
        id
      });
    }
    for (const [key, def] of Object.entries(ITEM_DEFS)) {
      const id = Number(key);
      if (Number.isNaN(id) || !def?.name) continue;
      entries.push({
        slug: def.name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, ''),
        id
      });
    }
    return entries;
  }

  private resolveBlockOrItemId(query: string): number | null {
    if (!query) return null;
    const trimmed = query.trim();
    if (/^\d+$/.test(trimmed)) {
      const num = parseInt(trimmed, 10);
      if (num !== Block.AIR && (BLOCK_DEFS[num] || ITEM_DEFS[num])) {
        return num;
      }
      return null;
    }

    const normQuery = this.normalizeName(trimmed);
    if (!normQuery) return null;

    // 1. Exact normalized match on ITEM_DEFS then BLOCK_DEFS
    for (const [key, def] of Object.entries(ITEM_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name) === normQuery) {
        return id;
      }
    }
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && id !== Block.AIR && def?.name && this.normalizeName(def.name) === normQuery) {
        return id;
      }
    }

    // 2. Prefix normalized match
    for (const [key, def] of Object.entries(ITEM_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name).startsWith(normQuery)) {
        return id;
      }
    }
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && id !== Block.AIR && def?.name && this.normalizeName(def.name).startsWith(normQuery)) {
        return id;
      }
    }

    // 3. Substring normalized match
    for (const [key, def] of Object.entries(ITEM_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name).includes(normQuery)) {
        return id;
      }
    }
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && id !== Block.AIR && def?.name && this.normalizeName(def.name).includes(normQuery)) {
        return id;
      }
    }

    return null;
  }

  private handleAutocomplete() {
    if (!this.inputEl) return;
    const val = this.inputEl.value;
    if (!val.startsWith('/')) return;

    const endsWithSpace = val.endsWith(' ');
    const tokens = val.slice(1).split(/\s+/);

    // Completing command name
    if (tokens.length === 1 && !endsWithSpace) {
      const partial = '/' + tokens[0].toLowerCase();
      const matches = COMMAND_LIST.filter((c) => c.startsWith(partial));
      if (matches.length === 1) {
        this.inputEl.value = matches[0] + ' ';
      } else if (matches.length > 1) {
        this.addMessage(`§7Commands: ${matches.join(', ')}`, true);
      }
      return;
    }

    const cmd = tokens[0].toLowerCase();
    const argIndex = endsWithSpace ? tokens.length : tokens.length - 1;
    const partialArg = endsWithSpace ? '' : tokens[tokens.length - 1].toLowerCase();
    let candidates: string[] = [];

    if (cmd === 'gamemode' || cmd === 'gm') {
      if (argIndex === 1) candidates = ['survival', 'creative'];
    } else if (cmd === 'time') {
      if (argIndex === 1) candidates = ['set'];
      else if (argIndex === 2 && tokens[1]?.toLowerCase() === 'set') {
        candidates = ['day', 'noon', 'sunset', 'night'];
      }
    } else if (cmd === 'weather') {
      if (argIndex === 1) candidates = ['clear', 'rain', 'thunder'];
    } else if (cmd === 'enchant') {
      if (argIndex === 1) candidates = [...ENCHANTMENT_TYPES];
    } else if (cmd === 'give') {
      if (argIndex === 1) {
        candidates = this.getAllItemSlugCandidates().map((e) => e.slug);
      }
    } else if (cmd === 'setblock') {
      if (argIndex === 4) {
        candidates = ['air', ...this.getAllItemSlugCandidates().filter((e) => BLOCK_DEFS[e.id]).map((e) => e.slug)];
      }
    } else if (cmd === 'fill') {
      if (argIndex === 7) {
        candidates = ['air', ...this.getAllItemSlugCandidates().filter((e) => BLOCK_DEFS[e.id]).map((e) => e.slug)];
      } else if (argIndex === 8) {
        candidates = ['hollow', 'outline', 'replace'];
      }
    } else if (cmd === 'pvp') {
      if (argIndex === 1) candidates = ['on', 'off'];
    }

    if (candidates.length === 0) return;

    const normPartial = this.normalizeName(partialArg);
    const matches = candidates.filter((c) =>
      c.toLowerCase().startsWith(partialArg) ||
      (normPartial.length > 0 && this.normalizeName(c).startsWith(normPartial))
    );

    if (matches.length === 1) {
      const prefix = endsWithSpace
        ? val
        : val.slice(0, val.length - tokens[tokens.length - 1].length);
      this.inputEl.value = `${prefix}${matches[0]} `;
    } else if (matches.length > 1) {
      // Complete longest common prefix if useful
      let lcp = matches[0];
      for (let i = 1; i < matches.length; i++) {
        while (!matches[i].startsWith(lcp) && lcp.length > 0) {
          lcp = lcp.slice(0, -1);
        }
      }
      if (lcp.length > partialArg.length) {
        const prefix = endsWithSpace
          ? val
          : val.slice(0, val.length - tokens[tokens.length - 1].length);
        this.inputEl.value = `${prefix}${lcp}`;
      } else {
        const preview = matches.slice(0, 8).join(', ') + (matches.length > 8 ? ` (+${matches.length - 8})` : '');
        this.addMessage(`§7Suggestions: ${preview}`, true);
      }
    }
  }

  public submitInput() {
    if (!this.inputEl) return;
    const text = this.inputEl.value.trim();
    if (text) {
      if (this.commandHistory[this.commandHistory.length - 1] !== text) {
        this.commandHistory.push(text);
        if (this.commandHistory.length > 50) {
          this.commandHistory.shift();
        }
      }
      this.historyIndex = -1;
      this.historyDraft = '';

      if (text.startsWith('/')) {
        this.handleCommand(text);
      } else {
        this.addMessage(`<${this.localPlayerName}> ${text}`);
        this.onBroadcastChat?.(text);
      }
    }
    this.close();
  }

  private initEvents() {
    if (!this.inputEl) return;
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.submitInput();
      } else if (e.key === 'Escape') {
        this.close();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.commandHistory.length === 0) return;
        if (this.historyIndex === -1) {
          this.historyDraft = this.inputEl!.value;
          this.historyIndex = this.commandHistory.length - 1;
        } else if (this.historyIndex > 0) {
          this.historyIndex--;
        }
        this.inputEl!.value = this.commandHistory[this.historyIndex] ?? '';
        const len = this.inputEl!.value.length;
        this.inputEl!.setSelectionRange(len, len);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.historyIndex === -1) return;
        if (this.historyIndex < this.commandHistory.length - 1) {
          this.historyIndex++;
          this.inputEl!.value = this.commandHistory[this.historyIndex] ?? '';
        } else {
          this.historyIndex = -1;
          this.inputEl!.value = this.historyDraft;
        }
        const len = this.inputEl!.value.length;
        this.inputEl!.setSelectionRange(len, len);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        this.handleAutocomplete();
      }
    });
  }

  public open(startWithSlash: boolean = false) {
    this.isOpen = true;
    this.historyIndex = -1;
    this.historyDraft = '';
    this.player.controls.unlockPointer();
    if (this.containerEl) {
      this.containerEl.classList.remove('hidden');
    }
    if (this.messagesEl) {
      for (const child of Array.from(this.messagesEl.children)) {
        (child as HTMLElement).style.opacity = '1';
      }
    }
    if (this.inputEl) {
      this.inputEl.value = startWithSlash ? '/' : '';
      this.inputEl.focus();
    }
  }

  public close() {
    this.isOpen = false;
    this.historyIndex = -1;
    if (this.inputEl) {
      this.inputEl.value = '';
      this.inputEl.blur();
    }
    if (this.containerEl) {
      this.containerEl.classList.add('hidden');
    }
    this.player.controls.lockPointer();
  }

  /**
   * Parses Minecraft §0-§f color codes safely into colored <span> fragments using textContent (no XSS, no raw §).
   */
  private appendFormattedMessage(el: HTMLElement, msg: string) {
    let currentColor: string | null = null;
    let buffer = '';

    const flush = () => {
      if (!buffer) return;
      const span = document.createElement('span');
      if (currentColor) {
        span.style.color = currentColor;
      }
      span.textContent = buffer;
      el.appendChild(span);
      buffer = '';
    };

    for (let i = 0; i < msg.length; i++) {
      if (msg[i] === '§' && i + 1 < msg.length) {
        const code = msg[i + 1].toLowerCase();
        if (MC_COLOR_MAP[code] || code === 'r') {
          flush();
          currentColor = code === 'r' ? null : MC_COLOR_MAP[code];
          i++;
          continue;
        }
      }
      buffer += msg[i];
    }
    flush();
  }

  public addMessage(msg: string, isSystem: boolean = false) {
    if (!this.messagesEl || typeof document === 'undefined') return;

    const el = document.createElement('div');
    el.className = isSystem ? 'chat-msg system' : 'chat-msg';
    el.style.transition = 'opacity 0.6s ease';
    el.style.opacity = '1';
    this.appendFormattedMessage(el, msg);
    this.messagesEl.appendChild(el);

    if (this.messagesEl.children.length > 20) {
      this.messagesEl.removeChild(this.messagesEl.children[0]);
    }
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;

    // Smooth passive fade-out after 8s when chat input is closed
    window.setTimeout(() => {
      if (!this.isOpen && el.parentElement === this.messagesEl) {
        el.style.opacity = '0';
      }
    }, 8000);
  }

  private handleCommand(cmdText: string) {
    const parts = cmdText.slice(1).trim().split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    const args = parts.slice(1);

    switch (cmd) {
      case 'gamemode':
      case 'gm': {
        const mode = args[0]?.toLowerCase();
        if (mode === 'c' || mode === 'creative' || mode === '1') {
          this.player.gameMode = 'creative';
          this.player.isFlying = true;
          this.addMessage('§aSet game mode to Creative Mode', true);
        } else if (mode === 's' || mode === 'survival' || mode === '0') {
          this.player.gameMode = 'survival';
          this.player.isFlying = false;
          this.addMessage('§aSet game mode to Survival Mode', true);
        } else {
          this.addMessage('§cUsage: /gamemode <survival|creative>', true);
        }
        break;
      }

      case 'time': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can change world time', true);
          break;
        }
        if (args[0]?.toLowerCase() === 'set') {
          const timeArg = args[1]?.toLowerCase();
          let updated = false;
          if (timeArg === 'day') {
            this.dayNight.setTimeOfDay('day');
            this.addMessage('§aSet the time to 1000', true);
            updated = true;
          } else if (timeArg === 'night') {
            this.dayNight.setTimeOfDay('night');
            this.addMessage('§aSet the time to 18000', true);
            updated = true;
          } else if (timeArg === 'noon') {
            this.dayNight.setTimeOfDay('noon');
            this.addMessage('§aSet the time to 6000', true);
            updated = true;
          } else if (timeArg === 'sunset') {
            this.dayNight.setTimeOfDay('sunset');
            this.addMessage('§aSet the time to 12000', true);
            updated = true;
          } else {
            const num = parseInt(timeArg, 10);
            if (!isNaN(num)) {
              this.dayNight.setTime(num);
              this.addMessage(`§aSet the time to ${num}`, true);
              updated = true;
            } else {
              this.addMessage('§cUsage: /time set <day|night|noon|sunset|<number>>', true);
            }
          }
          if (updated) this.onTimeWeatherChanged?.();
        } else {
          this.addMessage('§cUsage: /time set <day|night|noon|sunset|<number>>', true);
        }
        break;
      }

      case 'tp': {
        if (args.length === 1 && args[0] && this.onTeleportToPlayer) {
          const dest = this.onTeleportToPlayer(args[0]);
          if (dest) {
            this.player.setPosition(dest.x, dest.y, dest.z);
            this.addMessage(`§aTeleported to ${args[0]}`, true);
          } else {
            this.addMessage(`§cPlayer not found: ${args[0]}`, true);
          }
        } else if (args.length >= 3) {
          const x = parseFloat(args[0]);
          const y = parseFloat(args[1]);
          const z = parseFloat(args[2]);
          if (!isNaN(x) && !isNaN(y) && !isNaN(z)) {
            this.player.setPosition(x, y, z);
            this.addMessage(`§aTeleported to ${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`, true);
          } else {
            this.addMessage('§cUsage: /tp <x> <y> <z> | /tp <player>', true);
          }
        } else {
          this.addMessage('§cUsage: /tp <x> <y> <z> | /tp <player>', true);
        }
        break;
      }

      case 'give': {
        const itemArg = args[0];
        const parsedCount = parseInt(args[1] || '64', 10);
        const count = !isNaN(parsedCount) && parsedCount > 0 ? Math.min(640, parsedCount) : 64;
        const itemId = this.resolveBlockOrItemId(itemArg);

        if (itemId !== null) {
          this.inventory.addItem(itemId, count);
          this.addMessage(`§aGave ${count} [${getItemName(itemId)}] to Player`, true);
        } else {
          this.addMessage(`§cUnknown item: ${itemArg || '(missing)'}`, true);
        }
        break;
      }

      case 'enchant': {
        const rawType = (args[0] || '').toLowerCase() as EnchantmentType;
        if (!ENCHANTMENT_TYPES.includes(rawType)) {
          this.addMessage(`§cUsage: /enchant <${ENCHANTMENT_TYPES.join('|')}> [level]`, true);
          break;
        }
        const rawLevel = args[1] ? parseInt(args[1], 10) : 1;
        const level = !isNaN(rawLevel) ? Math.max(1, Math.min(5, rawLevel)) : 1;

        const slotIdx = this.inventory.getSelectedSlot();
        const held = this.inventory.getSelectedItem() as (ItemStack & {
          enchantments?: ItemEnchantment[];
          enchanted?: boolean;
          enchantment?: string;
        }) | null;

        if (!held) {
          this.addMessage('§cHold an item in your hand to enchant it!', true);
          break;
        }

        const existing = Array.isArray(held.enchantments) ? [...held.enchantments] : [];
        const existingIdx = existing.findIndex((e) => e.type === rawType);
        if (existingIdx >= 0) {
          existing[existingIdx] = { type: rawType, level };
        } else {
          existing.push({ type: rawType, level });
        }

        const updated: ItemStack & {
          enchantments?: ItemEnchantment[];
          enchanted?: boolean;
          enchantment?: string;
        } = {
          ...held,
          enchantments: existing,
          enchanted: true,
          enchantment: `${rawType.replace('_', ' ')} ${level}`
        };

        this.inventory.setSlot(slotIdx, updated);
        this.player.setHeldItem(updated.id, updated);
        this.player.sounds.playEnchant();
        this.addMessage(`§dEnchanted [${getItemName(held.id)}] with ${rawType} ${level}`, true);
        break;
      }

      case 'weather': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can change weather', true);
          break;
        }
        const type = args[0]?.toLowerCase();
        let updated = false;
        if (type === 'clear' || type === 'sun') {
          this.weatherSystem?.setWeather('clear');
          this.addMessage('§aSet the weather to clear', true);
          updated = true;
        } else if (type === 'rain') {
          this.weatherSystem?.setWeather('rain');
          this.addMessage('§aSet the weather to rain', true);
          updated = true;
        } else if (type === 'thunder' || type === 'storm') {
          this.weatherSystem?.setWeather('thunder');
          this.addMessage('§aSet the weather to thunderstorm', true);
          updated = true;
        } else {
          this.addMessage('§cUsage: /weather <clear|rain|thunder>', true);
        }
        if (updated) this.onTimeWeatherChanged?.();
        break;
      }

      case 'kick': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can kick players', true);
          break;
        }
        const target = args[0];
        if (!target || !this.onKickPlayer) {
          this.addMessage('§cUsage: /kick <player>', true);
          break;
        }
        if (this.onKickPlayer(target)) {
          this.addMessage(`§eKicked ${target} from the room`, true);
        } else {
          this.addMessage(`§cPlayer not found or cannot kick: ${target}`, true);
        }
        break;
      }

      case 'pvp': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can toggle PvP', true);
          break;
        }
        const arg = args[0]?.toLowerCase();
        if (arg === 'on' || arg === 'true') {
          this.onTogglePvp?.(true);
        } else if (arg === 'off' || arg === 'false') {
          this.onTogglePvp?.(false);
        } else {
          this.addMessage('§cUsage: /pvp <on|off>', true);
        }
        break;
      }

      case 'setblock': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can edit blocks with commands', true);
          break;
        }
        const world = this.player.world;
        const pos = this.player.position;
        if (args.length < 4 || !world) {
          this.addMessage('§cUsage: /setblock <x> <y> <z> <block>', true);
          break;
        }
        const bx = this.parseRelativeCoord(args[0], pos.x);
        const by = this.parseRelativeCoord(args[1], pos.y);
        const bz = this.parseRelativeCoord(args[2], pos.z);
        const block = this.resolveBlockId(args[3]);
        if (bx === null || by === null || bz === null || block === null) {
          this.addMessage('§cInvalid coordinates or unknown block', true);
          break;
        }
        if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) {
          this.addMessage(`§cY coordinate must be within 0..${TerrainGenerator.CHUNK_HEIGHT - 1}`, true);
          break;
        }
        const prevBlock = world.getBlock(bx, by, bz);
        const edits: BatchBlockEdit[] = [{ x: bx, y: by, z: bz, block }];
        world.setBlocksBatch(edits);
        this.pushUndoSnapshot([{ x: bx, y: by, z: bz, block: prevBlock }]);
        this.onBuilderBlockBatch?.(world.currentDimension, edits);
        this.addMessage(`§aSet block at ${bx}, ${by}, ${bz}`, true);
        break;
      }

      case 'fill': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can fill regions with commands', true);
          break;
        }
        const world = this.player.world;
        const pos = this.player.position;
        if (args.length < 7 || !world) {
          this.addMessage('§cUsage: /fill <x1> <y1> <z1> <x2> <y2> <z2> <block> [hollow|outline|replace <filter>]', true);
          break;
        }
        const x1 = this.parseRelativeCoord(args[0], pos.x);
        const y1 = this.parseRelativeCoord(args[1], pos.y);
        const z1 = this.parseRelativeCoord(args[2], pos.z);
        const x2 = this.parseRelativeCoord(args[3], pos.x);
        const y2 = this.parseRelativeCoord(args[4], pos.y);
        const z2 = this.parseRelativeCoord(args[5], pos.z);
        const block = this.resolveBlockId(args[6]);
        if (x1 === null || y1 === null || z1 === null || x2 === null || y2 === null || z2 === null || block === null) {
          this.addMessage('§cInvalid coordinates or unknown block', true);
          break;
        }
        const minX = Math.min(x1, x2);
        const maxX = Math.max(x1, x2);
        const minY = Math.max(0, Math.min(y1, y2));
        const maxY = Math.min(TerrainGenerator.CHUNK_HEIGHT - 1, Math.max(y1, y2));
        const minZ = Math.min(z1, z2);
        const maxZ = Math.max(z1, z2);
        if (maxY < minY) {
          this.addMessage('§cFill region is outside world height bounds', true);
          break;
        }
        const volume = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
        if (volume > MAX_BUILDER_VOLUME) {
          this.addMessage(`§cFill volume (${volume}) exceeds maximum of ${MAX_BUILDER_VOLUME} blocks`, true);
          break;
        }
        const mode = (args[7] || '').toLowerCase();
        const filterBlock = mode === 'replace' ? this.resolveBlockId(args[8]) : null;
        if (mode === 'replace' && args[8] && filterBlock === null) {
          this.addMessage(`§cUnknown filter block: ${args[8]}`, true);
          break;
        }
        const edits: BatchBlockEdit[] = [];
        const prevEdits: BatchBlockEdit[] = [];
        for (let y = minY; y <= maxY; y++) {
          for (let z = minZ; z <= maxZ; z++) {
            for (let x = minX; x <= maxX; x++) {
              const isShell =
                x === minX || x === maxX ||
                y === minY || y === maxY ||
                z === minZ || z === maxZ;
              if (mode === 'outline' && !isShell) continue;
              const prev = world.getBlock(x, y, z);
              if (mode === 'replace' && filterBlock !== null && prev !== filterBlock) continue;
              const targetBlock = mode === 'hollow' && !isShell ? Block.AIR : block;
              edits.push({ x, y, z, block: targetBlock });
              prevEdits.push({ x, y, z, block: prev });
            }
          }
        }
        if (edits.length > 0) {
          world.setBlocksBatch(edits);
          this.pushUndoSnapshot(prevEdits);
          this.onBuilderBlockBatch?.(world.currentDimension, edits);
        }
        this.addMessage(`§aSuccessfully filled ${edits.length} block(s)`, true);
        break;
      }

      case 'clone': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can clone regions with commands', true);
          break;
        }
        const world = this.player.world;
        const pos = this.player.position;
        if (args.length < 9 || !world) {
          this.addMessage('§cUsage: /clone <x1> <y1> <z1> <x2> <y2> <z2> <dx> <dy> <dz>', true);
          break;
        }
        const x1 = this.parseRelativeCoord(args[0], pos.x);
        const y1 = this.parseRelativeCoord(args[1], pos.y);
        const z1 = this.parseRelativeCoord(args[2], pos.z);
        const x2 = this.parseRelativeCoord(args[3], pos.x);
        const y2 = this.parseRelativeCoord(args[4], pos.y);
        const z2 = this.parseRelativeCoord(args[5], pos.z);
        const destX = this.parseRelativeCoord(args[6], pos.x);
        const destY = this.parseRelativeCoord(args[7], pos.y);
        const destZ = this.parseRelativeCoord(args[8], pos.z);
        if (
          x1 === null || y1 === null || z1 === null ||
          x2 === null || y2 === null || z2 === null ||
          destX === null || destY === null || destZ === null
        ) {
          this.addMessage('§cUsage: /clone <x1> <y1> <z1> <x2> <y2> <z2> <dx> <dy> <dz>', true);
          break;
        }
        const minX = Math.min(x1, x2);
        const maxX = Math.max(x1, x2);
        const minY = Math.max(0, Math.min(y1, y2));
        const maxY = Math.min(TerrainGenerator.CHUNK_HEIGHT - 1, Math.max(y1, y2));
        const minZ = Math.min(z1, z2);
        const maxZ = Math.max(z1, z2);
        if (maxY < minY) {
          this.addMessage('§cClone source region is outside world height bounds', true);
          break;
        }
        const volume = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
        if (volume > MAX_BUILDER_VOLUME) {
          this.addMessage(`§cClone volume (${volume}) exceeds maximum of ${MAX_BUILDER_VOLUME} blocks`, true);
          break;
        }
        // Snapshot source blocks first so overlapping clones are deterministic
        const copied: { rx: number; ry: number; rz: number; block: Block }[] = [];
        for (let y = minY; y <= maxY; y++) {
          for (let z = minZ; z <= maxZ; z++) {
            for (let x = minX; x <= maxX; x++) {
              copied.push({
                rx: x - minX,
                ry: y - minY,
                rz: z - minZ,
                block: world.getBlock(x, y, z)
              });
            }
          }
        }
        const edits: BatchBlockEdit[] = [];
        const prevEdits: BatchBlockEdit[] = [];
        for (const cell of copied) {
          const tx = destX + cell.rx;
          const ty = destY + cell.ry;
          const tz = destZ + cell.rz;
          if (ty < 0 || ty >= TerrainGenerator.CHUNK_HEIGHT) continue;
          const prev = world.getBlock(tx, ty, tz);
          edits.push({ x: tx, y: ty, z: tz, block: cell.block });
          prevEdits.push({ x: tx, y: ty, z: tz, block: prev });
        }
        if (edits.length > 0) {
          world.setBlocksBatch(edits);
          this.pushUndoSnapshot(prevEdits);
          this.onBuilderBlockBatch?.(world.currentDimension, edits);
        }
        this.addMessage(`§aCloned ${edits.length} block(s)`, true);
        break;
      }

      case 'undo': {
        if (this.canExecuteWorldCommand && !this.canExecuteWorldCommand()) {
          this.addMessage('§cOnly the room host can undo block edits', true);
          break;
        }
        const world = this.player.world;
        const snap = this.undoStack.pop();
        if (!snap || snap.length === 0 || !world) {
          this.addMessage('§eNothing to undo', true);
          break;
        }
        world.setBlocksBatch(snap);
        this.onBuilderBlockBatch?.(world.currentDimension, snap);
        this.addMessage(`§aUndid ${snap.length} block change(s)`, true);
        break;
      }

      case 'seed': {
        const seedVal = this.player.world?.generator?.seed;
        this.addMessage(`§aWorld Seed: §f${seedVal ?? 'unknown'}`, true);
        break;
      }

      case 'list': {
        if (this.onListPlayers) {
          this.addMessage(`§eOnline: ${this.onListPlayers()}`, true);
        } else {
          this.addMessage(`§eOnline: ${this.localPlayerName}`, true);
        }
        break;
      }

      case 'kill': {
        this.player.takeDamage(100);
        this.addMessage('§cOuch! That looked like it hurt.', true);
        break;
      }

      case 'help': {
        this.addMessage('§eCommands: /gamemode, /time set, /weather, /tp, /give, /setblock, /fill, /clone, /undo, /seed, /enchant, /pvp, /kick, /list, /kill', true);
        break;
      }

      default:
        this.addMessage(`§cUnknown command: /${cmd}. Type /help for help.`, true);
        break;
    }
  }

  private parseRelativeCoord(token: string | undefined, base: number): number | null {
    if (!token) return null;
    const t = token.trim();
    const baseFloor = Math.floor(base);
    if (t === '~') return baseFloor;
    if (t.startsWith('~')) {
      const offset = Number(t.slice(1));
      if (!Number.isFinite(offset)) return null;
      return Math.floor(baseFloor + offset);
    }
    const num = Number(t);
    if (!Number.isFinite(num)) return null;
    return Math.floor(num);
  }

  private resolveBlockId(query: string | undefined): Block | null {
    if (!query) return null;
    const trimmed = query.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (lower === 'air' || lower === '0') return Block.AIR;
    if (/^\d+$/.test(trimmed)) {
      const num = parseInt(trimmed, 10);
      if (BLOCK_DEFS[num]) return num as Block;
      return null;
    }
    const normQuery = this.normalizeName(trimmed);
    if (!normQuery) return null;
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name) === normQuery) {
        return id as Block;
      }
    }
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name).startsWith(normQuery)) {
        return id as Block;
      }
    }
    for (const [key, def] of Object.entries(BLOCK_DEFS)) {
      const id = Number(key);
      if (!Number.isNaN(id) && def?.name && this.normalizeName(def.name).includes(normQuery)) {
        return id as Block;
      }
    }
    return null;
  }

  private pushUndoSnapshot(prevEdits: BatchBlockEdit[]): void {
    if (prevEdits.length === 0) return;
    this.undoStack.push(prevEdits);
    while (this.undoStack.length > MAX_UNDO_HISTORY) {
      this.undoStack.shift();
    }
  }
}
