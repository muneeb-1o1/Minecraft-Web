import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { FurnaceManager, FurnaceData, FUEL_DURATIONS, SMELT_RECIPES } from '../gameplay/FurnaceManager';
import { TextureAtlas } from '../textures/TextureAtlas';
import { ITEM_DEFS, ItemId } from '../world/BlockTypes';
import { SoundManager } from '../audio/SoundManager';
import { AdvancementManager } from '../gameplay/Advancements';
import { DragDropManager } from './DragDropManager';

export class FurnaceGUI {
  public player: Player;
  public inventory: Inventory;
  public furnaceManager: FurnaceManager;
  public atlas: TextureAtlas;
  public sounds: SoundManager;
  public dragDrop: DragDropManager;
  public advancements?: AdvancementManager;

  public isOpen: boolean = false;
  public activePos: { x: number; y: number; z: number } | null = null;

  private screenModal: HTMLElement;
  private inputSlotEl: HTMLElement;
  private fuelSlotEl: HTMLElement;
  private outputSlotEl: HTMLElement;
  private flameIconEl: HTMLElement;
  private cookProgressFillEl: HTMLElement;
  private playerSlotsEl: HTMLElement;
  private hotbarSlotsEl: HTMLElement;

  constructor(
    player: Player,
    inventory: Inventory,
    furnaceManager: FurnaceManager,
    atlas: TextureAtlas,
    sounds: SoundManager,
    dragDrop?: DragDropManager
  ) {
    this.player = player;
    this.inventory = inventory;
    this.furnaceManager = furnaceManager;
    this.atlas = atlas;
    this.sounds = sounds;
    this.dragDrop = dragDrop ?? new DragDropManager(atlas, sounds);

    this.screenModal = document.getElementById('furnace-screen')!;
    this.inputSlotEl = document.getElementById('furnace-input-slot')!;
    this.fuelSlotEl = document.getElementById('furnace-fuel-slot')!;
    this.outputSlotEl = document.getElementById('furnace-output-slot')!;
    this.flameIconEl = document.getElementById('furnace-flame-icon')!;
    this.cookProgressFillEl = document.getElementById('furnace-cook-progress')!;
    this.playerSlotsEl = document.getElementById('furnace-player-slots')!;
    this.hotbarSlotsEl = document.getElementById('furnace-hotbar-slots')!;

    this.initElements();
  }

  public get draggedStack(): ItemStack | null {
    return this.dragDrop.heldStack;
  }

  public set draggedStack(stack: ItemStack | null) {
    this.dragDrop.heldStack = stack;
  }

  private initElements() {
    document.getElementById('furnace-close-btn')?.addEventListener('click', () => {
      this.close();
    });

    // Input slot
    this.dragDrop.bindSlotPress(this.inputSlotEl, (e) => {
      const furnace = this.getActiveFurnace();
      if (!furnace) return;
      this.dragDrop.handleSlotInteraction(
        e,
        () => furnace.input,
        (s) => {
          furnace.input = s;
        },
        {
          onShiftClick: (stack) => this.moveToInventory(stack, () => {
            furnace.input = null;
          })
        }
      );
      if (this.activePos) {
        this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      this.render();
    });
    this.dragDrop.bindTooltip(this.inputSlotEl, () => this.getActiveFurnace()?.input ?? null);

    // Fuel slot
    this.dragDrop.bindSlotPress(this.fuelSlotEl, (e) => {
      const furnace = this.getActiveFurnace();
      if (!furnace) return;
      this.dragDrop.handleSlotInteraction(
        e,
        () => furnace.fuel,
        (s) => {
          furnace.fuel = s;
        },
        {
          filter: (s) => Boolean(FUEL_DURATIONS[s.id]),
          onShiftClick: (stack) => this.moveToInventory(stack, () => {
            furnace.fuel = null;
          })
        }
      );
      if (this.activePos) {
        this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      this.render();
    });
    this.dragDrop.bindTooltip(this.fuelSlotEl, () => this.getActiveFurnace()?.fuel ?? null);

    // Output slot (take only)
    this.dragDrop.bindSlotPress(this.outputSlotEl, (e) => {
      const furnace = this.getActiveFurnace();
      if (!furnace) return;
      this.dragDrop.handleSlotInteraction(
        e,
        () => furnace.output,
        (s) => {
          furnace.output = s;
        },
        {
          readOnly: true,
          onPickup: (picked) => {
            this.onCollectOutput(picked.id, picked.count);
          },
          onShiftClick: (stack) => {
            const added = this.inventory.addItem(
              stack.id,
              stack.count,
              stack.durability,
              stack.maxDurability,
              stack.enchantments
            );
            if (added) {
              furnace.output = null;
              this.onCollectOutput(stack.id, stack.count);
              return true;
            }
            return false;
          }
        }
      );
      if (this.activePos) {
        this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
      }
      this.render();
    });
    this.dragDrop.bindTooltip(this.outputSlotEl, () => this.getActiveFurnace()?.output ?? null);

    // Generate player slots in furnace window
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
    this.isOpen = true;
    this.dragDrop.setContainerOpen(true);
    this.screenModal.classList.remove('hidden');
    this.player.controls.unlockPointer();
    this.advancements?.award('hot_topic');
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

  private getActiveFurnace(): FurnaceData | null {
    if (!this.activePos) return null;
    return this.furnaceManager.getFurnace(this.activePos.x, this.activePos.y, this.activePos.z);
  }

  private onCollectOutput(outputId: number, count: number) {
    const recipe = SMELT_RECIPES.find((r) => r.output === outputId);
    const totalXp = (recipe?.xp ?? 0.5) * count;
    if (totalXp > 0) {
      this.player.addXp(totalXp);
    }

    if (outputId === ItemId.IRON_INGOT) {
      this.advancements?.award('acquire_hardware');
    }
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
    const furnace = this.getActiveFurnace();
    if (!furnace) return false;

    const maxStack = ITEM_DEFS[stack.id]?.maxStack || 64;

    // 1. If valid fuel, try moving into fuel slot
    if (FUEL_DURATIONS[stack.id]) {
      if (!furnace.fuel) {
        furnace.fuel = { ...stack };
        this.inventory.setSlot(slotIndex, null);
        if (this.activePos) this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
        return true;
      } else if (furnace.fuel.id === stack.id && furnace.fuel.count < maxStack) {
        const transfer = Math.min(stack.count, maxStack - furnace.fuel.count);
        furnace.fuel.count += transfer;
        const remaining = stack.count - transfer;
        this.inventory.setSlot(slotIndex, remaining > 0 ? { ...stack, count: remaining } : null);
        if (transfer > 0 && this.activePos) this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
        return transfer > 0;
      }
    }

    // 2. If smeltable input, try moving into input slot
    if (this.furnaceManager.getRecipe(stack.id)) {
      if (!furnace.input) {
        furnace.input = { ...stack };
        this.inventory.setSlot(slotIndex, null);
        if (this.activePos) this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
        return true;
      } else if (furnace.input.id === stack.id && furnace.input.count < maxStack) {
        const transfer = Math.min(stack.count, maxStack - furnace.input.count);
        furnace.input.count += transfer;
        const remaining = stack.count - transfer;
        this.inventory.setSlot(slotIndex, remaining > 0 ? { ...stack, count: remaining } : null);
        if (transfer > 0 && this.activePos) this.furnaceManager.notifyFurnaceChanged(this.activePos.x, this.activePos.y, this.activePos.z);
        return transfer > 0;
      }
    }

    // 3. Otherwise transfer between hotbar (0-8) and main inventory (9-35)
    const start = slotIndex < 9 ? 9 : 0;
    const end = slotIndex < 9 ? 36 : 9;
    let remaining = stack.count;

    if (maxStack > 1 && stack.durability === undefined && (!stack.enchantments || stack.enchantments.length === 0)) {
      for (let target = start; target < end && remaining > 0; target++) {
        const existing = this.inventory.getSlot(target);
        if (
          existing &&
          existing.id === stack.id &&
          existing.count < maxStack &&
          existing.durability === undefined &&
          (!existing.enchantments || existing.enchantments.length === 0)
        ) {
          const transfer = Math.min(remaining, maxStack - existing.count);
          this.inventory.setSlot(target, { ...existing, count: existing.count + transfer });
          remaining -= transfer;
        }
      }
    }

    if (remaining > 0) {
      for (let target = start; target < end; target++) {
        if (!this.inventory.getSlot(target)) {
          this.inventory.setSlot(target, { ...stack, count: remaining });
          remaining = 0;
          break;
        }
      }
    }

    if (remaining === 0) {
      this.inventory.setSlot(slotIndex, null);
      return true;
    } else if (remaining < stack.count) {
      this.inventory.setSlot(slotIndex, { ...stack, count: remaining });
      return true;
    }
    return false;
  }

  public render() {
    if (!this.isOpen) return;
    const furnace = this.getActiveFurnace();
    if (!furnace) return;

    // 1. Furnace slots
    this.dragDrop.renderSlotContent(this.inputSlotEl, furnace.input, this.atlas);
    this.dragDrop.renderSlotContent(this.fuelSlotEl, furnace.fuel, this.atlas);
    this.dragDrop.renderSlotContent(this.outputSlotEl, furnace.output, this.atlas);

    // 2. Burning fire indicator (flame height & opacity scale with remaining fuel)
    const isBurning = furnace.fuelTimeLeft > 0;
    const burnRatio =
      isBurning && furnace.maxFuelTime > 0
        ? Math.max(0.15, Math.min(1, furnace.fuelTimeLeft / furnace.maxFuelTime))
        : 0;
    this.flameIconEl.style.opacity = isBurning ? (0.45 + burnRatio * 0.55).toFixed(2) : '0.2';
    this.flameIconEl.style.transform = isBurning
      ? `scale(${(0.85 + burnRatio * 0.3).toFixed(2)})`
      : 'scale(1)';

    // 3. Cook progress arrow
    const cookPercent = Math.max(0, Math.min(100, (furnace.cookProgress / 10) * 100));
    this.cookProgressFillEl.style.width = `${cookPercent}%`;

    // 4. Player slots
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
