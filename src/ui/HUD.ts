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

export class HUD {
  public player: Player;
  public inventory: Inventory;
  public atlas: TextureAtlas;

  private hudElement: HTMLElement;
  private hotbarSlots: HTMLElement[] = [];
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

  private itemLabelTimer: number | null = null;
  private lastSelectedSlot: number = -1;
  private hudVisible: boolean = true;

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

    this.initHotbar();
    this.inventory.onChange = () => this.updateHotbar();
  }

  public show() {
    this.hudElement.classList.remove('hidden');
    this.setHudVisible(this.hudVisible);
    this.update();
  }

  public hide() {
    this.hudElement.classList.add('hidden');
    this.photoModeToastEl?.classList.add('hidden');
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

    this.hotbarSlots.forEach((slot, idx) => {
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
      const slotEl = this.hotbarSlots[i];
      if (!slotEl) continue;

      if (i === selectedIdx) {
        slotEl.classList.add('active');
      } else {
        slotEl.classList.remove('active');
      }

      slotEl.innerHTML = '';
      slotEl.classList.remove('enchanted-glow');
      const stack = this.inventory.getSlot(i);
      if (stack) {
        const iconUrl = this.atlas.getItemIconDataUrl(stack.id);
        const img = document.createElement('img');
        img.className = 'slot-icon';
        img.src = iconUrl;
        img.alt = getItemName(stack.id);
        slotEl.appendChild(img);

        if (stack.count > 1) {
          const countSpan = document.createElement('span');
          countSpan.className = 'slot-count';
          countSpan.textContent = stack.count.toString();
          slotEl.appendChild(countSpan);
        }

        if (stack.durability !== undefined && stack.maxDurability !== undefined && stack.durability < stack.maxDurability) {
          const durPercent = Math.max(0, Math.min(1, stack.durability / stack.maxDurability));
          const durBarContainer = document.createElement('div');
          durBarContainer.className = 'durability-bar-container';
          const durBarFill = document.createElement('div');
          durBarFill.className = 'durability-bar-fill';
          durBarFill.style.width = `${durPercent * 100}%`;
          if (durPercent > 0.5) durBarFill.style.backgroundColor = '#55ff55';
          else if (durPercent > 0.2) durBarFill.style.backgroundColor = '#ffff55';
          else durBarFill.style.backgroundColor = '#ff5555';
          durBarContainer.appendChild(durBarFill);
          slotEl.appendChild(durBarContainer);
        }

        if (this.isStackEnchanted(stack as EnchantableStack)) {
          slotEl.classList.add('enchanted-glow');
        }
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

  // Render 10 pixel-art SVG hearts, armor shields, drumsticks, and oxygen bubbles
  private updateStatusBars() {
    if (this.player.gameMode === 'creative') {
      this.armorBar.classList.add('hidden');
      this.healthBar.innerHTML = '';
      this.hungerBar.innerHTML = '';
      this.airBar.classList.add('hidden');
      return;
    }

    // Armor: 20 points (10 shields)
    const armorDefense = this.inventory.getArmorDefense();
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

    // Health: 20 points (10 hearts)
    let healthHtml = '';
    const currentHealth = Math.round(this.player.health);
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

    // Hunger: 20 points (10 drumsticks)
    let hungerHtml = '';
    const currentHunger = Math.round(this.player.hunger);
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

    // Air: show bubbles whenever head is underwater or while air is recovering back to full
    if (this.player.isHeadUnderwater || this.player.air < this.player.maxAir) {
      this.airBar.classList.remove('hidden');
      let airHtml = '';
      const bubbles = Math.ceil((this.player.air / this.player.maxAir) * 10);
      for (let i = 0; i < 10; i++) {
        airHtml += i < bubbles ? AIR_SVG_FULL : AIR_SVG_POPPED;
      }
      this.airBar.innerHTML = airHtml;
    } else {
      this.airBar.classList.add('hidden');
    }

    // Exp bar
    const xpPct = `${this.player.xp % 100}%`;
    const lvlStr = this.player.level.toString();
    this.expBarFill.style.width = xpPct;
    this.expLevel.textContent = lvlStr;
    if (this.xpBarFillEl) this.xpBarFillEl.style.width = xpPct;
    if (this.xpLevelEl) this.xpLevelEl.textContent = lvlStr;
  }
}
