import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { TextureAtlas } from '../textures/TextureAtlas';
import { getItemName, ItemEnchantment } from '../world/BlockTypes';

type EnchantableStack = ItemStack & {
  enchantments?: ItemEnchantment[];
  enchanted?: boolean;
  enchantment?: string;
};

const HEART_SVG_FULL = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a0505" d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z"/><path fill="#ff1e2d" d="M1 2h2v1h1v1h1V3h1V2h2v3H7v1H6v1H5v1H4V7H3V6H2V5H1V2z"/><rect x="2" y="3" width="1" height="1" fill="#ff9e9e"/></svg></span>`;
const HEART_SVG_HALF = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a0505" d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z"/><path fill="#382426" d="M5 3h1V2h2v3H7v1H6v1H5v1H4V3h1z"/><path fill="#ff1e2d" d="M1 2h2v1h1v1h1v4H4V7H3V6H2V5H1V2z"/><rect x="2" y="3" width="1" height="1" fill="#ff9e9e"/></svg></span>`;
const HEART_SVG_EMPTY = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a0505" d="M1 1h2v1h1v1h1V2h1V1h2v1h1v3H8v1H7v1H6v1H5v1H4V8H3V7H2V6H1V5H0V2h1V1z"/><path fill="#382426" d="M1 2h2v1h1v1h1V3h1V2h2v3H7v1H6v1H5v1H4V7H3V6H2V5H1V2z"/></svg></span>`;

const ARMOR_SVG_FULL = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a1f28" d="M1 0h7v1h1v4H8v2H7v1H6v1H3V8H2V7H1V5H0V1h1V0z"/><path fill="#c8d4e3" d="M1 1h7v4H7v2H6v1H3V7H2V5H1V1z"/><path fill="#ffffff" d="M2 2h2v3H3V4H2V2z"/><path fill="#8695a8" d="M5 2h2v3H6v2H5V2z"/></svg></span>`;
const ARMOR_SVG_HALF = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a1f28" d="M1 0h7v1h1v4H8v2H7v1H6v1H3V8H2V7H1V5H0V1h1V0z"/><path fill="#3b424d" d="M5 1h3v4H7v2H6v1H4V1h1z"/><path fill="#c8d4e3" d="M1 1h3v7H3V7H2V5H1V1z"/><path fill="#ffffff" d="M2 2h2v3H3V4H2V2z"/></svg></span>`;
const ARMOR_SVG_EMPTY = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#1a1f28" d="M1 0h7v1h1v4H8v2H7v1H6v1H3V8H2V7H1V5H0V1h1V0z"/><path fill="#3b424d" d="M1 1h7v4H7v2H6v1H3V7H2V5H1V1z"/></svg></span>`;

const HUNGER_SVG_FULL = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#201008" d="M4 0h3v1h1v1h1v3H8v1H6v1H4V6H3v1H2v1H0V6h1V5h1V4h1V2h1V0z"/><path fill="#c46b28" d="M4 1h3v1h1v3H6v1H4V4H3V2h1V1z"/><rect x="5" y="2" width="2" height="1" fill="#e69853"/><path fill="#efe6d5" d="M1 6h2v1H2v1H1V6z"/></svg></span>`;
const HUNGER_SVG_HALF = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#201008" d="M4 0h3v1h1v1h1v3H8v1H6v1H4V6H3v1H2v1H0V6h1V5h1V4h1V2h1V0z"/><path fill="#3d2c24" d="M4 1h3v1h1v3H6v1H4V1z"/><path fill="#c46b28" d="M4 1h1v4H4V4H3V2h1V1z"/><path fill="#efe6d5" d="M1 6h2v1H2v1H1V6z"/></svg></span>`;
const HUNGER_SVG_EMPTY = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#201008" d="M4 0h3v1h1v1h1v3H8v1H6v1H4V6H3v1H2v1H0V6h1V5h1V4h1V2h1V0z"/><path fill="#3d2c24" d="M4 1h3v1h1v3H6v1H4V4H3V2h1V1z"/><path fill="#877f73" d="M1 6h2v1H2v1H1V6z"/></svg></span>`;

const AIR_SVG_FULL = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><path fill="#0b3a66" d="M2 0h5v1h1v1h1v5H8v1H7v1H2V8H1V7H0V2h1V1h1V0z"/><path fill="#3bb7ff" d="M2 1h5v1h1v5H7v1H2V7H1V2h1V1z"/><rect x="2" y="2" width="2" height="2" fill="#d9f6ff"/><rect x="5" y="5" width="1" height="1" fill="#8ce0ff"/></svg></span>`;
const AIR_SVG_POPPED = `<span class="stat-icon-svg"><svg viewBox="0 0 9 9" aria-hidden="true"><rect x="2" y="1" width="1" height="1" fill="#8ce0ff"/><rect x="6" y="1" width="1" height="1" fill="#8ce0ff"/><rect x="1" y="4" width="1" height="1" fill="#8ce0ff"/><rect x="7" y="4" width="1" height="1" fill="#8ce0ff"/><rect x="3" y="7" width="1" height="1" fill="#8ce0ff"/><rect x="5" y="7" width="1" height="1" fill="#8ce0ff"/></svg></span>`;

interface HotbarSlotCache {
  el: HTMLElement;
  img: HTMLImageElement;
  countSpan: HTMLSpanElement;
  durContainer: HTMLDivElement;
  durFill: HTMLDivElement;
  signature: string;
  itemId: number;
  active: boolean;
  enchanted: boolean;
}

export class HUD {
  public player: Player;
  public inventory: Inventory;
  public atlas: TextureAtlas;

  public onDropItem?: () => void;
  public onToggleFullscreen?: () => void;
  public onToggleOrientation?: () => void;
  public onToggleVoiceMic?: () => void;
  public onToggleVoiceSpeaker?: () => void;
  public onToggleVoiceMode?: () => void;
  public onToggleTabList?: () => void;

  private hudElement: HTMLElement;
  private hotbarSlots: HTMLElement[] = [];
  private slotCaches: HotbarSlotCache[] = [];
  private itemLabel: HTMLElement;
  private heldItemNameEl: HTMLElement | null;
  private armorBar: HTMLElement;
  private healthBar: HTMLElement;
  private hungerBar: HTMLElement;
  private airBar: HTMLElement;
  private expBarFill: HTMLElement;
  private xpBarFillEl: HTMLElement | null;
  private expLevel: HTMLElement;
  private xpLevelEl: HTMLElement | null;
  private photoModeToastEl: HTMLElement | null;
  private fpsPillEl: HTMLElement | null;
  private bossBarContainer: HTMLElement | null;
  private bossBarTitle: HTMLElement | null;
  private bossBarFill: HTMLElement | null;
  private coopHudPill: HTMLElement | null = null;
  private voiceHudBar: HTMLElement | null = null;
  private voiceMicBtn: HTMLButtonElement | null = null;
  private voiceSpeakerBtn: HTMLButtonElement | null = null;
  private voiceModeBtn: HTMLButtonElement | null = null;
  private voiceSpeakingBadge: HTMLElement | null = null;
  private tabPlayerListEl: HTMLElement | null = null;
  private tabRoomTitleEl: HTMLElement | null = null;
  private tabRoomTransportEl: HTMLElement | null = null;
  private tabPlayerRowsEl: HTMLElement | null = null;
  private lastCoopPillText: string = '';
  private lastVoiceSig: string = '';
  private touchFullscreenBtn: HTMLElement | null = null;
  private touchRotateBtn: HTMLElement | null = null;

  private itemLabelTimer: number | null = null;
  private lastSelectedSlot: number = -1;
  private hudVisible: boolean = true;

  // Status bar caches to prevent 60Hz DOM churn
  private lastGameMode: string = '';
  private lastArmorDefense: number = -1;
  private lastHealth: number = -1;
  private lastHunger: number = -1;
  private lastAirBubbles: number = -1;
  private lastAirVisible: boolean = false;
  private lastXpPct: string = '';
  private lastLevel: string = '';
  private lastBossSig: string = 'hidden';

  constructor(player: Player, inventory: Inventory, atlas: TextureAtlas) {
    this.player = player;
    this.inventory = inventory;
    this.atlas = atlas;

    this.hudElement = document.getElementById('hud')!;
    this.itemLabel = document.getElementById('item-label')!;
    this.heldItemNameEl = document.getElementById('held-item-name');
    this.armorBar = document.getElementById('armor-bar')!;
    this.healthBar = document.getElementById('health-bar')!;
    this.hungerBar = document.getElementById('hunger-bar')!;
    this.airBar = document.getElementById('air-bar')!;
    this.expBarFill = document.getElementById('exp-bar-fill')!;
    this.xpBarFillEl = document.getElementById('xp-bar-fill');
    this.expLevel = document.getElementById('exp-level')!;
    this.xpLevelEl = document.getElementById('xp-level');
    this.photoModeToastEl = document.getElementById('photo-mode-toast');
    this.fpsPillEl = document.getElementById('fps-pill');
    this.bossBarContainer = document.getElementById('boss-bar-container');
    this.bossBarTitle = document.getElementById('boss-bar-title');
    this.bossBarFill = document.getElementById('boss-bar-fill');
    this.coopHudPill = document.getElementById('coop-hud-pill');
    this.voiceHudBar = document.getElementById('voice-hud-bar');
    this.voiceMicBtn = document.getElementById('voice-mic-btn') as HTMLButtonElement | null;
    this.voiceSpeakerBtn = document.getElementById('voice-speaker-btn') as HTMLButtonElement | null;
    this.voiceModeBtn = document.getElementById('voice-mode-btn') as HTMLButtonElement | null;
    this.voiceSpeakingBadge = document.getElementById('voice-speaking-badge');
    this.tabPlayerListEl = document.getElementById('tab-player-list');
    this.tabRoomTitleEl = document.getElementById('tab-room-title');
    this.tabRoomTransportEl = document.getElementById('tab-room-transport');
    this.tabPlayerRowsEl = document.getElementById('tab-player-rows');

    this.initHotbar();
    this.initTouchQuickButtons();
    this.initVoiceButtons();
    this.inventory.onChange = () => this.updateHotbar();
  }

  private initVoiceButtons() {
    const bindBtn = (btn: HTMLElement | null, cb: () => void) => {
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.player.sounds.playClick();
        cb();
      });
    };
    bindBtn(this.voiceMicBtn, () => this.onToggleVoiceMic?.());
    bindBtn(this.voiceSpeakerBtn, () => this.onToggleVoiceSpeaker?.());
    bindBtn(this.voiceModeBtn, () => this.onToggleVoiceMode?.());
    bindBtn(this.coopHudPill, () => this.onToggleTabList?.());
  }

  public show() {
    this.hudElement.classList.remove('hidden');
    this.setHudVisible(this.hudVisible);
    this.update();
  }

  public hide() {
    this.hudElement.classList.add('hidden');
    this.photoModeToastEl?.classList.add('hidden');
    this.tabPlayerListEl?.classList.add('hidden');
  }

  public setHudVisible(visible: boolean) {
    this.hudVisible = visible;
    if (visible) {
      this.hudElement.classList.remove('hud-hidden');
      this.photoModeToastEl?.classList.add('hidden');
    } else {
      this.hudElement.classList.add('hud-hidden');
      if (!this.hudElement.classList.contains('hidden')) {
        this.photoModeToastEl?.classList.remove('hidden');
      }
    }
  }

  public setFpsPillVisible(visible: boolean) {
    if (!this.fpsPillEl) {
      this.fpsPillEl = document.getElementById('fps-pill');
    }
    this.fpsPillEl?.classList.toggle('hidden', !visible);
  }

  public syncFullscreenState(active: boolean) {
    if (!this.touchFullscreenBtn) {
      this.touchFullscreenBtn = document.getElementById('touch-fullscreen-btn');
    }
    this.touchFullscreenBtn?.classList.toggle('active', active);
  }

  public syncOrientationState(locked: boolean) {
    if (!this.touchRotateBtn) {
      this.touchRotateBtn = document.getElementById('touch-rotate-btn');
    }
    this.touchRotateBtn?.classList.toggle('active', locked);
  }

  private initTouchQuickButtons() {
    const bindAction = (id: string, getCb: () => (() => void) | undefined) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      let lastTouchTs = 0;

      btn.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        lastTouchTs = performance.now();
        getCb()?.();
      }, { passive: false });

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (performance.now() - lastTouchTs < 400) return;
        getCb()?.();
      });
    };

    this.touchFullscreenBtn = document.getElementById('touch-fullscreen-btn');
    this.touchRotateBtn = document.getElementById('touch-rotate-btn');

    bindAction('touch-drop-btn', () => this.onDropItem);
    bindAction('touch-fullscreen-btn', () => this.onToggleFullscreen);
    bindAction('touch-rotate-btn', () => this.onToggleOrientation);
  }

  private isStackEnchanted(stack: EnchantableStack | null | undefined): boolean {
    if (!stack) return false;
    return Boolean(
      (stack.enchantments && stack.enchantments.length > 0) ||
      stack.enchanted ||
      stack.enchantment
    );
  }

  private initHotbar() {
    const slots = document.querySelectorAll('.hotbar-slot');
    this.hotbarSlots = Array.from(slots) as HTMLElement[];
    this.slotCaches = [];

    this.hotbarSlots.forEach((slot, idx) => {
      slot.innerHTML = '';

      const img = document.createElement('img');
      img.className = 'slot-icon';
      img.style.display = 'none';

      const countSpan = document.createElement('span');
      countSpan.className = 'slot-count';
      countSpan.style.display = 'none';

      const durContainer = document.createElement('div');
      durContainer.className = 'durability-bar-container';
      durContainer.style.display = 'none';

      const durFill = document.createElement('div');
      durFill.className = 'durability-bar-fill';
      durContainer.appendChild(durFill);

      slot.appendChild(img);
      slot.appendChild(countSpan);
      slot.appendChild(durContainer);

      this.slotCaches.push({
        el: slot,
        img,
        countSpan,
        durContainer,
        durFill,
        signature: '__uninit__',
        itemId: -1,
        active: slot.classList.contains('active'),
        enchanted: false
      });

      let lastTouchSelectAt = 0;
      slot.addEventListener('touchstart', (e) => {
        e.stopPropagation();
        lastTouchSelectAt = performance.now();
        this.inventory.setSelectedSlot(idx);
        this.player.sounds.playClick();
      }, { passive: true });

      slot.addEventListener('click', (e) => {
        e.stopPropagation();
        if (performance.now() - lastTouchSelectAt < 450) return;
        this.inventory.setSelectedSlot(idx);
        this.player.sounds.playClick();
      });
    });

    this.updateHotbar();
  }

  public updateHotbar() {
    const selectedIdx = this.inventory.getSelectedSlot();

    for (let i = 0; i < 9; i++) {
      const cache = this.slotCaches[i];
      if (!cache) continue;

      const isActive = i === selectedIdx;
      if (isActive !== cache.active) {
        cache.active = isActive;
        cache.el.classList.toggle('active', isActive);
      }

      const stack = this.inventory.getSlot(i);
      if (!stack) {
        if (cache.signature !== '') {
          cache.signature = '';
          cache.itemId = -1;
          cache.img.style.display = 'none';
          cache.img.removeAttribute('src');
          cache.img.alt = '';
          cache.countSpan.style.display = 'none';
          cache.durContainer.style.display = 'none';
          if (cache.enchanted) {
            cache.enchanted = false;
            cache.el.classList.remove('enchanted-glow');
          }
        }
        continue;
      }

      const enchanted = this.isStackEnchanted(stack as EnchantableStack);
      const hasDur =
        stack.durability !== undefined &&
        stack.maxDurability !== undefined &&
        stack.durability < stack.maxDurability;
      const durPct = hasDur
        ? Math.round(Math.max(0, Math.min(1, stack.durability! / stack.maxDurability!)) * 100)
        : -1;
      const sig = `${stack.id}|${stack.count}|${durPct}|${enchanted ? 1 : 0}`;

      if (sig === cache.signature) continue;
      cache.signature = sig;

      if (cache.itemId !== stack.id) {
        cache.itemId = stack.id;
        cache.img.src = this.atlas.getItemIconDataUrl(stack.id);
        cache.img.alt = getItemName(stack.id);
      }
      cache.img.style.display = '';

      if (stack.count > 1) {
        cache.countSpan.textContent = stack.count.toString();
        cache.countSpan.style.display = '';
      } else {
        cache.countSpan.style.display = 'none';
      }

      if (durPct >= 0) {
        cache.durContainer.style.display = '';
        cache.durFill.style.width = `${durPct}%`;
        if (durPct > 50) cache.durFill.style.backgroundColor = '#55ff55';
        else if (durPct > 20) cache.durFill.style.backgroundColor = '#ffff55';
        else cache.durFill.style.backgroundColor = '#ff5555';
      } else {
        cache.durContainer.style.display = 'none';
      }

      if (enchanted !== cache.enchanted) {
        cache.enchanted = enchanted;
        cache.el.classList.toggle('enchanted-glow', enchanted);
      }
    }

    // If selected slot or held item changed, update player's 3D held item and popup label
    const stack = this.inventory.getSelectedItem();
    const itemId = stack ? stack.id : 0;
    if (selectedIdx !== this.lastSelectedSlot || itemId !== this.player.currentHeldItemId) {
      const slotChanged = selectedIdx !== this.lastSelectedSlot;
      this.lastSelectedSlot = selectedIdx;
      this.player.setHeldItem(itemId);

      // Popup label on slot change
      if (slotChanged) {
        if (stack) {
          this.showItemLabel(getItemName(stack.id));
        } else {
          this.hideItemLabel();
        }
      }
    }
  }

  public showItemLabel(name: string) {
    this.itemLabel.textContent = name;
    this.itemLabel.classList.add('show');
    if (this.heldItemNameEl) {
      this.heldItemNameEl.textContent = name;
    }

    if (this.itemLabelTimer !== null) {
      clearTimeout(this.itemLabelTimer);
    }
    this.itemLabelTimer = window.setTimeout(() => {
      this.hideItemLabel();
    }, 2000);
  }

  public hideItemLabel() {
    this.itemLabel.classList.remove('show');
    if (this.heldItemNameEl) {
      this.heldItemNameEl.textContent = '';
    }
  }

  public update() {
    this.updateStatusBars();
    this.updateHotbar();
  }

  // Render 10 pixel-art SVG hearts, armor shields, drumsticks, and oxygen bubbles (cached)
  private updateStatusBars() {
    if (this.player.gameMode === 'creative') {
      if (this.lastGameMode !== 'creative') {
        this.lastGameMode = 'creative';
        this.armorBar.classList.add('hidden');
        this.healthBar.innerHTML = '';
        this.hungerBar.innerHTML = '';
        this.airBar.classList.add('hidden');
        this.lastArmorDefense = -1;
        this.lastHealth = -1;
        this.lastHunger = -1;
        this.lastAirBubbles = -1;
        this.lastAirVisible = false;
      }
      return;
    }

    this.lastGameMode = this.player.gameMode;

    // Armor: 20 points (10 shields)
    const armorDefense = this.inventory.getArmorDefense();
    if (armorDefense !== this.lastArmorDefense) {
      this.lastArmorDefense = armorDefense;
      if (armorDefense > 0) {
        this.armorBar.classList.remove('hidden');
        let armorHtml = '';
        for (let i = 0; i < 10; i++) {
          const val = i * 2;
          if (armorDefense <= val) {
            armorHtml += ARMOR_SVG_EMPTY;
          } else if (armorDefense === val + 1) {
            armorHtml += ARMOR_SVG_HALF;
          } else {
            armorHtml += ARMOR_SVG_FULL;
          }
        }
        this.armorBar.innerHTML = armorHtml;
      } else {
        this.armorBar.classList.add('hidden');
      }
    }

    // Health: 20 points (10 hearts)
    const currentHealth = Math.round(this.player.health);
    if (currentHealth !== this.lastHealth) {
      this.lastHealth = currentHealth;
      let healthHtml = '';
      for (let i = 0; i < 10; i++) {
        const heartValue = i * 2;
        if (currentHealth <= heartValue) {
          healthHtml += HEART_SVG_EMPTY;
        } else if (currentHealth === heartValue + 1) {
          healthHtml += HEART_SVG_HALF;
        } else {
          healthHtml += HEART_SVG_FULL;
        }
      }
      this.healthBar.innerHTML = healthHtml;
    }

    // Hunger: 20 points (10 drumsticks)
    const currentHunger = Math.round(this.player.hunger);
    if (currentHunger !== this.lastHunger) {
      this.lastHunger = currentHunger;
      let hungerHtml = '';
      for (let i = 0; i < 10; i++) {
        const val = i * 2;
        if (currentHunger <= val) {
          hungerHtml += HUNGER_SVG_EMPTY;
        } else if (currentHunger === val + 1) {
          hungerHtml += HUNGER_SVG_HALF;
        } else {
          hungerHtml += HUNGER_SVG_FULL;
        }
      }
      this.hungerBar.innerHTML = hungerHtml;
    }

    // Air: show bubbles whenever head is underwater or while air is recovering back to full
    const showAir = this.player.isHeadUnderwater || this.player.air < this.player.maxAir;
    const bubbles = showAir ? Math.ceil((this.player.air / this.player.maxAir) * 10) : -1;
    if (showAir !== this.lastAirVisible || bubbles !== this.lastAirBubbles) {
      this.lastAirVisible = showAir;
      this.lastAirBubbles = bubbles;
      if (showAir) {
        this.airBar.classList.remove('hidden');
        let airHtml = '';
        for (let i = 0; i < 10; i++) {
          airHtml += i < bubbles ? AIR_SVG_FULL : AIR_SVG_POPPED;
        }
        this.airBar.innerHTML = airHtml;
      } else {
        this.airBar.classList.add('hidden');
      }
    }

    // Exp bar
    const xpPct = `${this.player.xp % 100}%`;
    const lvlStr = this.player.level.toString();
    if (xpPct !== this.lastXpPct) {
      this.lastXpPct = xpPct;
      this.expBarFill.style.width = xpPct;
      if (this.xpBarFillEl) this.xpBarFillEl.style.width = xpPct;
    }
    if (lvlStr !== this.lastLevel) {
      this.lastLevel = lvlStr;
      this.expLevel.textContent = lvlStr;
      if (this.xpLevelEl) this.xpLevelEl.textContent = lvlStr;
    }
  }

  public updateBossBar(title: string | null, ratio: number) {
    if (!this.bossBarContainer || !this.bossBarFill || !this.bossBarTitle) return;
    if (!title || ratio <= 0) {
      if (this.lastBossSig !== 'hidden') {
        this.lastBossSig = 'hidden';
        this.bossBarContainer.classList.add('hidden');
      }
      return;
    }
    const clampedPct = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10));
    const sig = `${title}:${clampedPct}`;
    if (sig === this.lastBossSig) return;
    this.lastBossSig = sig;
    this.bossBarContainer.classList.remove('hidden');
    if (this.bossBarTitle.textContent !== title) {
      this.bossBarTitle.textContent = title;
    }
    this.bossBarFill.style.width = `${clampedPct}%`;
  }

  public updateCoopStatus(info: { active: boolean; roomCode?: string; peerCount?: number; pingMs?: number; transport?: string; status?: string } | null) {
    if (!this.coopHudPill && typeof document !== 'undefined') {
      this.coopHudPill = document.getElementById('coop-hud-pill');
    }
    if (!this.coopHudPill) return;
    if (!info || !info.active || !info.roomCode) {
      if (this.lastCoopPillText !== 'hidden') {
        this.lastCoopPillText = 'hidden';
        this.coopHudPill.classList.add('hidden');
        this.coopHudPill.classList.remove('reconnecting');
      }
      return;
    }
    const isReconnecting = info.status === 'reconnecting' || info.status === 'connecting';
    const isOnline =
      info.transport === 'websocket' || info.transport === 'webrtc' || info.transport === 'internet';
    const modeTag = isOnline ? 'ONLINE' : 'LOCAL';
    const suffix = isReconnecting ? ' · RECONNECTING' : '';
    const text = `ROOM ${info.roomCode} · ${modeTag} · ${info.peerCount ?? 1}P · ${info.pingMs ?? 0}ms${suffix}`;
    if (isReconnecting) {
      this.coopHudPill.classList.add('reconnecting');
    } else {
      this.coopHudPill.classList.remove('reconnecting');
    }
    if (text !== this.lastCoopPillText) {
      this.lastCoopPillText = text;
      this.coopHudPill.textContent = text;
      this.coopHudPill.classList.remove('hidden');
    }
  }

  public updateVoiceStatus(info: {
    active: boolean;
    micActive?: boolean;
    deafened?: boolean;
    speaking?: boolean;
    mode?: 'squad' | 'proximity';
    speakingNames?: string[];
  } | null) {
    if (!this.voiceHudBar && typeof document !== 'undefined') {
      this.voiceHudBar = document.getElementById('voice-hud-bar');
      this.voiceMicBtn = document.getElementById('voice-mic-btn') as HTMLButtonElement | null;
      this.voiceSpeakerBtn = document.getElementById('voice-speaker-btn') as HTMLButtonElement | null;
      this.voiceModeBtn = document.getElementById('voice-mode-btn') as HTMLButtonElement | null;
      this.voiceSpeakingBadge = document.getElementById('voice-speaking-badge');
    }
    if (!this.voiceHudBar) return;
    if (!info || !info.active) {
      if (this.lastVoiceSig !== 'hidden') {
        this.lastVoiceSig = 'hidden';
        this.voiceHudBar.classList.add('hidden');
      }
      return;
    }

    const isTouch = typeof document !== 'undefined' && document.body?.classList?.contains('has-touch');
    const speakersText = info.speakingNames && info.speakingNames.length > 0
      ? `LIVE: ${info.speakingNames.slice(0, 2).join(', ')}${info.speakingNames.length > 2 ? '…' : ''}`
      : '';
    const sig = `${isTouch ? 1 : 0}:${info.micActive ? 1 : 0}:${info.deafened ? 1 : 0}:${info.speaking ? 1 : 0}:${info.mode || 'squad'}:${speakersText}`;
    if (sig === this.lastVoiceSig) return;
    this.lastVoiceSig = sig;

    this.voiceHudBar.classList.remove('hidden');
    if (this.voiceMicBtn) {
      this.voiceMicBtn.textContent = info.micActive
        ? (isTouch ? 'Mic: LIVE' : 'Mic: LIVE (V)')
        : (isTouch ? 'Mic: OFF' : 'Mic: OFF (V)');
      this.voiceMicBtn.classList.toggle('active', Boolean(info.micActive));
      this.voiceMicBtn.classList.toggle('speaking', Boolean(info.micActive && info.speaking));
    }
    if (this.voiceSpeakerBtn) {
      this.voiceSpeakerBtn.textContent = info.deafened
        ? (isTouch ? 'Spk: MUTE' : 'Spk: MUTED (M)')
        : (isTouch ? 'Spk: ON' : 'Spk: ON (M)');
      this.voiceSpeakerBtn.classList.toggle('active', !info.deafened);
      this.voiceSpeakerBtn.classList.toggle('muted', Boolean(info.deafened));
    }
    if (this.voiceModeBtn) {
      this.voiceModeBtn.textContent = info.mode === 'proximity'
        ? (isTouch ? '3D' : '3D PROX (B)')
        : (isTouch ? 'ALL' : 'ALL (B)');
      this.voiceModeBtn.classList.toggle('active', info.mode !== 'proximity');
    }
    if (this.voiceSpeakingBadge) {
      if (speakersText) {
        this.voiceSpeakingBadge.textContent = speakersText;
        this.voiceSpeakingBadge.classList.remove('hidden');
      } else {
        this.voiceSpeakingBadge.classList.add('hidden');
      }
    }
  }

  public setTabListVisible(
    visible: boolean,
    data?: {
      roomCode: string;
      transport: string;
      peers: {
        peerId: string;
        name: string;
        colorIndex: number;
        isHost: boolean;
        pingMs: number;
        dimension: string;
      }[];
      isHost: boolean;
      localPeerId: string;
      paletteColors: readonly string[];
      voiceStates?: Record<string, { micActive: boolean; speaking: boolean; muted: boolean }>;
      peerPositions?: Record<string, { x: number; y: number; z: number; dim: string }>;
      localPos?: { x: number; y: number; z: number; dim: string };
      onTogglePeerMute?: (peerId: string) => void;
      onKick?: (peerId: string) => void;
      onTeleportToPeer?: (peerId: string) => void;
      onCopyRoomCode?: () => void;
      onSendEmote?: (emote: 'wave' | 'celebrate' | 'here') => void;
    }
  ) {
    if (!this.tabPlayerListEl && typeof document !== 'undefined') {
      this.tabPlayerListEl = document.getElementById('tab-player-list');
      this.tabRoomTitleEl = document.getElementById('tab-room-title');
      this.tabRoomTransportEl = document.getElementById('tab-room-transport');
      this.tabPlayerRowsEl = document.getElementById('tab-player-rows');
    }
    if (!this.tabPlayerListEl || !visible || !data) {
      this.tabPlayerListEl?.classList.add('hidden');
      return;
    }

    if (this.tabRoomTitleEl) {
      this.tabRoomTitleEl.textContent = '';
      const titleText = document.createElement('span');
      titleText.textContent = `Room ${data.roomCode} (${data.peers.length}/8)`;
      this.tabRoomTitleEl.appendChild(titleText);
      if (data.onCopyRoomCode || data.onSendEmote) {
        const actions = document.createElement('span');
        actions.className = 'tab-header-actions';
        if (data.onCopyRoomCode) {
          const copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'tab-code-btn';
          copyBtn.textContent = 'Copy Code';
          copyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            copyBtn.textContent = 'Copied!';
            data.onCopyRoomCode?.();
          });
          actions.appendChild(copyBtn);
        }
        if (data.onSendEmote) {
          const waveBtn = document.createElement('button');
          waveBtn.type = 'button';
          waveBtn.className = 'tab-code-btn';
          waveBtn.textContent = 'Wave';
          waveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            data.onSendEmote?.('wave');
          });
          actions.appendChild(waveBtn);
        }
        this.tabRoomTitleEl.appendChild(actions);
      }
    }
    if (this.tabRoomTransportEl) {
      this.tabRoomTransportEl.textContent =
        data.transport === 'websocket'
          ? 'ONLINE (WebSocket Relay)'
          : data.transport === 'webrtc'
            ? 'ONLINE (Internet P2P)'
            : data.transport === 'internet'
              ? 'ONLINE (Internet Relay)'
              : 'LOCAL (Same-Browser Tab)';
    }
    if (this.tabPlayerRowsEl) {
      this.tabPlayerRowsEl.textContent = '';
      for (const peer of data.peers) {
        const row = document.createElement('div');
        row.className = 'tab-player-row';

        const left = document.createElement('div');
        left.className = 'tab-player-left';

        const dot = document.createElement('span');
        dot.className = 'tab-player-dot';
        dot.style.backgroundColor = data.paletteColors[peer.colorIndex % data.paletteColors.length] || '#38bdf8';

        const nameSpan = document.createElement('span');
        nameSpan.textContent = peer.name + (peer.peerId === data.localPeerId ? ' (You)' : '');

        left.appendChild(dot);
        left.appendChild(nameSpan);

        if (peer.isHost) {
          const badge = document.createElement('span');
          badge.className = 'tab-player-badge';
          badge.textContent = '[HOST]';
          left.appendChild(badge);
        }

        const vState = data.voiceStates?.[peer.peerId];
        if (vState?.speaking) {
          const spkTag = document.createElement('span');
          spkTag.className = 'tab-voice-tag';
          spkTag.textContent = 'LIVE';
          left.appendChild(spkTag);
        } else if (vState?.micActive) {
          const micTag = document.createElement('span');
          micTag.className = 'tab-voice-tag';
          micTag.textContent = 'MIC';
          left.appendChild(micTag);
        }

        const right = document.createElement('div');
        right.className = 'tab-player-right';

        if (peer.peerId !== data.localPeerId && data.localPos && data.peerPositions?.[peer.peerId]) {
          const pPos = data.peerPositions[peer.peerId];
          if (pPos.dim === data.localPos.dim) {
            const distM = Math.round(
              Math.hypot(pPos.x - data.localPos.x, pPos.y - data.localPos.y, pPos.z - data.localPos.z)
            );
            const distSpan = document.createElement('span');
            distSpan.className = 'tab-peer-dist';
            distSpan.textContent = `${distM}m`;
            right.appendChild(distSpan);
          }
        }

        const dimSpan = document.createElement('span');
        dimSpan.textContent = peer.dimension.toUpperCase();
        const pingSpan = document.createElement('span');
        pingSpan.textContent = `${peer.pingMs}ms`;

        right.appendChild(dimSpan);
        right.appendChild(pingSpan);

        if (peer.peerId !== data.localPeerId && data.onTeleportToPeer) {
          const tpBtn = document.createElement('button');
          tpBtn.type = 'button';
          tpBtn.className = 'tab-peer-tp';
          tpBtn.textContent = 'TP';
          tpBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            data.onTeleportToPeer?.(peer.peerId);
          });
          right.appendChild(tpBtn);
        }

        if (peer.peerId !== data.localPeerId && data.onTogglePeerMute) {
          const muteBtn = document.createElement('button');
          muteBtn.type = 'button';
          muteBtn.className = `tab-voice-btn${vState?.muted ? ' muted' : ''}`;
          muteBtn.textContent = vState?.muted ? 'Unmute' : 'Mute';
          muteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            data.onTogglePeerMute?.(peer.peerId);
          });
          right.appendChild(muteBtn);
        }

        if (data.isHost && peer.peerId !== data.localPeerId && data.onKick) {
          const kickBtn = document.createElement('button');
          kickBtn.type = 'button';
          kickBtn.className = 'tab-kick-btn';
          kickBtn.textContent = 'Kick';
          kickBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            data.onKick?.(peer.peerId);
          });
          right.appendChild(kickBtn);
        }

        row.appendChild(left);
        row.appendChild(right);
        this.tabPlayerRowsEl.appendChild(row);
      }
    }

    this.tabPlayerListEl.classList.remove('hidden');
  }
}
