import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { BrewingManager, BrewingStandData } from '../gameplay/BrewingManager';
import { TextureAtlas } from '../textures/TextureAtlas';
import { SoundManager } from '../audio/SoundManager';
import { DragDropManager } from './DragDropManager';
import { ItemId, ITEM_DEFS } from '../world/BlockTypes';

export class BrewingGUI {
  public player: Player;
  public inventory: Inventory;
  public brewingManager: BrewingManager;
  public atlas: TextureAtlas;
  public sounds: SoundManager;
  public dragDrop: DragDropManager;
  public isOpen: boolean = false;

  private activePos: { x: number; y: number; z: number } | null = null;
  private screenModal: HTMLElement;
  private fuelSlotEl: HTMLElement;
  private ingredientSlotEl: HTMLElement;
  private bottleSlotEls: [HTMLElement, HTMLElement, HTMLElement];
  private fuelFillEl: HTMLElement;
  private progressFillEl: HTMLElement;
  private playerSlotsEl: HTMLElement;
  private hotbarSlotsEl: HTMLElement;
  private touchActionBar: HTMLElement | null;

  constructor(
    player: Player,
    inventory: Inventory,
    brewingManager: BrewingManager,
    atlas: TextureAtlas,
    sounds: SoundManager,
    dragDrop: DragDropManager
  ) {
    this.player = player;
    this.inventory = inventory;
    this.brewingManager = brewingManager;
    this.atlas = atlas;
    this.sounds = sounds;
    this.dragDrop = dragDrop;

    this.screenModal = document.getElementById('brewing-screen')!;
    this.fuelSlotEl = document.getElementById('brewing-fuel-slot')!;
    this.ingredientSlotEl = document.getElementById('brewing-ingredient-slot')!;
    this.bottleSlotEls = [
      document.getElementById('brewing-bottle-0')!,
      document.getElementById('brewing-bottle-1')!,
      document.getElementById('brewing-bottle-2')!
    ];
    this.fuelFillEl = document.getElementById('brewing-fuel-fill')!;
    this.progressFillEl = document.getElementById('brewing-progress-fill')!;
    this.playerSlotsEl = document.getElementById('brewing-player-slots')!;
    this.hotbarSlotsEl = document.getElementById('brewing-hotbar-slots')!;
    this.touchActionBar = document.getElementById('brewing-touch-actions');

    this.brewingManager.onStandUpdated = () => {
      if (this.isOpen) this.render();
    };

    this.initDOM();
  }

  private initDOM() {
    this.touchActionBar?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest?.('[data-touch-action-mode],[data-touch-mode]') as HTMLElement | null;
      const mode = (btn?.dataset.touchActionMode || btn?.dataset.touchMode) as 'tap' | 'quick' | 'split' | undefined;
      if (mode === 'tap' || mode === 'quick' || mode === 'split') {
        e.stopPropagation();
        this.dragDrop.setTouchActionMode(mode);
        this.sounds.playClick();
      }
    });
    document.getElementById('brewing-close-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    this.fuelSlotEl.addEventListener('mousedown', (e) => e.stopPropagation());
    this.ingredientSlotEl.addEventListener('mousedown', (e) => e.stopPropagation());
    this.bottleSlotEls.forEach((el) => el.addEventListener('mousedown', (e) => e.stopPropagation()));

    this.dragDrop.bindSlotPress(this.fuelSlotEl, (e) => {
      const stand = this.getActiveStand();
      if (!stand) return;
      this.dragDrop.handleSlotInteraction(
        e,
        () => stand.fuel,
        (s) => {
          stand.fuel = s;
        },
        {
          filter: (s) => s.id === ItemId.BLAZE_POWDER,
          onShiftClick: (stack) => this.moveToInventory(stack, () => { stand.fuel = null; })
        }
      );
      if (this.activePos) {
        this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      this.render();
    });
    this.dragDrop.bindTooltip(this.fuelSlotEl, () => this.getActiveStand()?.fuel ?? null);

    this.dragDrop.bindSlotPress(this.ingredientSlotEl, (e) => {
      const stand = this.getActiveStand();
      if (!stand) return;
      this.dragDrop.handleSlotInteraction(
        e,
        () => stand.ingredient,
        (s) => {
          stand.ingredient = s;
        },
        {
          onShiftClick: (stack) => this.moveToInventory(stack, () => { stand.ingredient = null; })
        }
      );
      if (this.activePos) {
        this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      this.render();
    });
    this.dragDrop.bindTooltip(this.ingredientSlotEl, () => this.getActiveStand()?.ingredient ?? null);

    for (let bi = 0; bi < 3; bi++) {
      const slotEl = this.bottleSlotEls[bi];
      this.dragDrop.bindSlotPress(slotEl, (e) => {
        const stand = this.getActiveStand();
        if (!stand) return;
        this.dragDrop.handleSlotInteraction(
          e,
          () => stand.bottles[bi],
          (s) => {
            stand.bottles[bi] = s;
          },
          {
            filter: (s) => BrewingManager.isValidBottleSlotItem(s.id),
            onShiftClick: (stack) => this.moveToInventory(stack, () => { stand.bottles[bi] = null; })
          }
        );
        if (this.activePos) {
          this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
        }
        this.render();
      });
      this.dragDrop.bindTooltip(slotEl, () => this.getActiveStand()?.bottles[bi] ?? null);
    }

    this.playerSlotsEl.innerHTML = '';
    for (let i = 9; i < 36; i++) {
      const slot = document.createElement('div');
      slot.className = 'slot';
      slot.dataset.slotIndex = i.toString();
      this.dragDrop.bindSlotPress(slot, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.inventory.getSlot(i),
          (s) => this.inventory.setSlot(i, s),
          {
            onShiftClick: (stack) => this.handlePlayerShiftClick(i, stack)
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(slot, () => this.inventory.getSlot(i));
      this.playerSlotsEl.appendChild(slot);
    }

    this.hotbarSlotsEl.innerHTML = '';
    for (let i = 0; i < 9; i++) {
      const slot = document.createElement('div');
      slot.className = 'slot';
      slot.dataset.slotIndex = i.toString();
      this.dragDrop.bindSlotPress(slot, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.inventory.getSlot(i),
          (s) => this.inventory.setSlot(i, s),
          {
            onShiftClick: (stack) => this.handlePlayerShiftClick(i, stack)
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(slot, () => this.inventory.getSlot(i));
      this.hotbarSlotsEl.appendChild(slot);
    }
  }

  public open(pos: { x: number; y: number; z: number }) {
    this.activePos = pos;
    this.brewingManager.getOrCreateStand(pos.x, pos.y, pos.z);
    this.isOpen = true;
    this.dragDrop.setContainerOpen(true);
    this.screenModal.classList.remove('hidden');
    this.player.controls.unlockPointer();
    this.render();
  }

  public close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dragDrop.setContainerOpen(false);
    this.screenModal.classList.add('hidden');
    this.activePos = null;
    this.dragDrop.returnHeldToInventory(this.inventory);
    this.dragDrop.hideTooltip();
    this.player.controls.lockPointer();
  }

  private getActiveStand(): BrewingStandData | null {
    if (!this.activePos) return null;
    return this.brewingManager.getOrCreateStand(this.activePos.x, this.activePos.y, this.activePos.z);
  }

  private moveToInventory(stack: ItemStack, clearSource: () => void): boolean {
    const added = this.inventory.addItem(
      stack.id,
      stack.count,
      stack.durability,
      stack.maxDurability,
      stack.enchantments
    );
    if (added) {
      clearSource();
      return true;
    }
    return false;
  }

  private handlePlayerShiftClick(slotIndex: number, stack: ItemStack): boolean {
    const stand = this.getActiveStand();
    if (!stand) return false;

    const maxStack = ITEM_DEFS[stack.id]?.maxStack || 64;

    if (stack.id === ItemId.BLAZE_POWDER) {
      if (!stand.fuel) {
        stand.fuel = { ...stack };
        this.inventory.setSlot(slotIndex, null);
        if (this.activePos) this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
        return true;
      } else if (stand.fuel.id === stack.id && stand.fuel.count < maxStack) {
        const transfer = Math.min(stack.count, maxStack - stand.fuel.count);
        stand.fuel.count += transfer;
        const remaining = stack.count - transfer;
        this.inventory.setSlot(slotIndex, remaining > 0 ? { ...stack, count: remaining } : null);
        if (transfer > 0 && this.activePos) this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
        return transfer > 0;
      }
    }

    if (BrewingManager.isValidBottleSlotItem(stack.id)) {
      for (let bi = 0; bi < 3; bi++) {
        if (!stand.bottles[bi]) {
          stand.bottles[bi] = { id: stack.id, count: 1 };
          if (stack.count > 1) {
            this.inventory.setSlot(slotIndex, { ...stack, count: stack.count - 1 });
          } else {
            this.inventory.setSlot(slotIndex, null);
          }
          if (this.activePos) this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
          return true;
        }
      }
    }

    if (!stand.ingredient) {
      stand.ingredient = { ...stack };
      this.inventory.setSlot(slotIndex, null);
      if (this.activePos) this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
      return true;
    } else if (stand.ingredient.id === stack.id && stand.ingredient.count < maxStack) {
      const transfer = Math.min(stack.count, maxStack - stand.ingredient.count);
      stand.ingredient.count += transfer;
      const remaining = stack.count - transfer;
      this.inventory.setSlot(slotIndex, remaining > 0 ? { ...stack, count: remaining } : null);
      if (transfer > 0 && this.activePos) this.brewingManager.notifyStandSynced(this.activePos.x, this.activePos.y, this.activePos.z);
      return transfer > 0;
    }

    return false;
  }

  public render() {
    if (!this.isOpen) return;
    const stand = this.getActiveStand();
    if (!stand) return;

    this.dragDrop.renderSlotContent(this.fuelSlotEl, stand.fuel, this.atlas);
    this.dragDrop.renderSlotContent(this.ingredientSlotEl, stand.ingredient, this.atlas);
    for (let bi = 0; bi < 3; bi++) {
      this.dragDrop.renderSlotContent(this.bottleSlotEls[bi], stand.bottles[bi], this.atlas);
    }

    const fuelPct = Math.max(0, Math.min(100, (stand.fuelCharges / BrewingManager.CHARGES_PER_POWDER) * 100));
    this.fuelFillEl.style.width = `${fuelPct}%`;

    const brewPct = Math.max(0, Math.min(100, (stand.brewTime / BrewingManager.MAX_BREW_TIME) * 100));
    this.progressFillEl.style.width = `${brewPct}%`;

    const mainSlotEls = this.playerSlotsEl.querySelectorAll('.slot');
    mainSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx + 9), this.atlas);
    });

    const hotbarSlotEls = this.hotbarSlotsEl.querySelectorAll('.slot');
    hotbarSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx), this.atlas);
    });
  }
}
