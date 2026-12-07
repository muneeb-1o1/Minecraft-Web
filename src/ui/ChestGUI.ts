import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { ChestManager } from '../gameplay/ChestManager';
import { TextureAtlas } from '../textures/TextureAtlas';
import { ITEM_DEFS } from '../world/BlockTypes';
import { SoundManager } from '../audio/SoundManager';
import { DragDropManager } from './DragDropManager';

export class ChestGUI {
  public player: Player;
  public inventory: Inventory;
  public chestManager: ChestManager;
  public atlas: TextureAtlas;
  public sounds: SoundManager;
  public dragDrop: DragDropManager;

  public isOpen: boolean = false;
  public activePos: { x: number; y: number; z: number } | null = null;

  private screenModal: HTMLElement;
  private chestSlotsEl: HTMLElement;
  private playerSlotsEl: HTMLElement;
  private hotbarSlotsEl: HTMLElement;

  constructor(
    player: Player,
    inventory: Inventory,
    chestManager: ChestManager,
    atlas: TextureAtlas,
    sounds: SoundManager,
    dragDrop?: DragDropManager
  ) {
    this.player = player;
    this.inventory = inventory;
    this.chestManager = chestManager;
    this.atlas = atlas;
    this.sounds = sounds;
    this.dragDrop = dragDrop ?? new DragDropManager(atlas, sounds);

    this.screenModal = document.getElementById('chest-screen')!;
    this.chestSlotsEl = document.getElementById('chest-storage-slots')!;
    this.playerSlotsEl = document.getElementById('chest-player-slots')!;
    this.hotbarSlotsEl = document.getElementById('chest-hotbar-slots')!;

    this.initElements();
  }

  public get draggedStack(): ItemStack | null {
    return this.dragDrop.heldStack;
  }

  public set draggedStack(stack: ItemStack | null) {
    this.dragDrop.heldStack = stack;
  }

  private initElements() {
    document.getElementById('chest-close-btn')?.addEventListener('click', () => {
      this.close();
    });

    // 27 chest slots
    this.chestSlotsEl.innerHTML = '';
    for (let i = 0; i < 27; i++) {
      const slot = document.createElement('div');
      slot.className = 'slot';
      slot.dataset.slotIndex = i.toString();
      this.dragDrop.bindSlotPress(slot, (e) => {
        const chest = this.getActiveChest();
        if (!chest) return;
        this.dragDrop.handleSlotInteraction(
          e,
          () => chest[i],
          (s) => {
            chest[i] = s;
          },
          {
            onShiftClick: (stack) => this.handleChestShiftClick(chest, i, stack)
          }
        );
        if (this.activePos) {
          this.chestManager.notifyChestChanged(this.activePos.x, this.activePos.y, this.activePos.z);
        }
        this.render();
      });
      this.dragDrop.bindTooltip(slot, () => {
        const chest = this.getActiveChest();
        return chest ? chest[i] : null;
      });
      this.chestSlotsEl.appendChild(slot);
    }

    // 27 player main inventory slots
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

    // 9 hotbar slots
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

  private getActiveChest(): (ItemStack | null)[] | null {
    if (!this.activePos) return null;
    return this.chestManager.getChest(this.activePos.x, this.activePos.y, this.activePos.z);
  }

  private handleChestShiftClick(chest: (ItemStack | null)[], slotIndex: number, stack: ItemStack): boolean {
    const added = this.inventory.addItem(
      stack.id,
      stack.count,
      stack.durability,
      stack.maxDurability,
      stack.enchantments
    );
    if (added) {
      chest[slotIndex] = null;
      if (this.activePos) {
        this.chestManager.notifyChestChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      return true;
    }
    return false;
  }

  private handlePlayerShiftClick(slotIndex: number, stack: ItemStack): boolean {
    const chest = this.getActiveChest();
    if (!chest) return false;

    const def = ITEM_DEFS[stack.id];
    const maxStack = def?.maxStack || 64;
    const isStackable =
      maxStack > 1 &&
      stack.durability === undefined &&
      (!stack.enchantments || stack.enchantments.length === 0);

    let remaining = stack.count;

    // 1. Merge into existing matching chest slots
    if (isStackable) {
      for (let i = 0; i < chest.length && remaining > 0; i++) {
        const target = chest[i];
        if (
          target &&
          target.id === stack.id &&
          target.count < maxStack &&
          target.durability === undefined &&
          (!target.enchantments || target.enchantments.length === 0)
        ) {
          const transfer = Math.min(remaining, maxStack - target.count);
          target.count += transfer;
          remaining -= transfer;
        }
      }
    }

    // 2. Place into empty chest slots
    if (remaining > 0) {
      for (let i = 0; i < chest.length && remaining > 0; i++) {
        if (!chest[i]) {
          const placeCount = Math.min(remaining, maxStack);
          chest[i] = { ...stack, count: placeCount };
          remaining -= placeCount;
        }
      }
    }

    if (remaining === 0) {
      this.inventory.setSlot(slotIndex, null);
      if (this.activePos) {
        this.chestManager.notifyChestChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      return true;
    } else if (remaining < stack.count) {
      this.inventory.setSlot(slotIndex, { ...stack, count: remaining });
      if (this.activePos) {
        this.chestManager.notifyChestChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      return true;
    }
    return false;
  }

  public render() {
    if (!this.isOpen) return;
    const chest = this.getActiveChest();
    if (!chest) return;

    // 1. Render chest slots
    const chestSlotEls = this.chestSlotsEl.querySelectorAll('.slot');
    chestSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, chest[idx], this.atlas);
    });

    // 2. Render player main inventory
    const playerSlotEls = this.playerSlotsEl.querySelectorAll('.slot');
    playerSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx + 9), this.atlas);
    });

    // 3. Render player hotbar
    const hotbarSlotEls = this.hotbarSlotsEl.querySelectorAll('.slot');
    hotbarSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx), this.atlas);
    });
  }
}
