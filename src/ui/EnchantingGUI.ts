import * as THREE from 'three';
import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { TextureAtlas } from '../textures/TextureAtlas';
import { ITEM_DEFS, ItemId } from '../world/BlockTypes';
import { EnchantingManager, EnchantOption } from '../gameplay/EnchantingManager';
import { DragDropManager } from './DragDropManager';

export class EnchantingGUI {
  public player: Player;
  public inventory: Inventory;
  public atlas: TextureAtlas;
  public enchantingManager: EnchantingManager;
  public dragDrop: DragDropManager;

  public isOpen: boolean = false;
  private screenModal: HTMLElement;
  private itemSlotEl: HTMLElement;
  private lapisSlotEl: HTMLElement | null;
  private bookshelfCountEl: HTMLElement | null;
  private optionsContainerEl: HTMLElement;
  private playerSlotsEl: HTMLElement;
  private hotbarSlotsEl: HTMLElement;
  private xpBadgeEl: HTMLElement;

  // The item and lapis catalyst currently placed inside the enchanting table
  public enchantedItem: ItemStack | null = null;
  public lapisStack: ItemStack | null = null;
  public tablePos?: THREE.Vector3;

  constructor(
    player: Player,
    inventory: Inventory,
    atlas: TextureAtlas,
    enchantingManager: EnchantingManager,
    dragDrop?: DragDropManager
  ) {
    this.player = player;
    this.inventory = inventory;
    this.atlas = atlas;
    this.enchantingManager = enchantingManager;
    this.dragDrop = dragDrop ?? new DragDropManager(atlas, player.sounds);

    this.screenModal = document.getElementById('enchanting-screen')!;
    this.itemSlotEl = document.getElementById('enchant-item-slot')!;
    this.lapisSlotEl = document.getElementById('enchant-lapis-slot');
    this.bookshelfCountEl = document.getElementById('enchant-bookshelf-count');
    this.optionsContainerEl = document.getElementById('enchant-options-list')!;
    this.playerSlotsEl = document.getElementById('enchant-player-slots')!;
    this.hotbarSlotsEl = document.getElementById('enchant-hotbar-slots')!;
    this.xpBadgeEl = document.getElementById('enchant-xp-badge')!;

    this.initElements();
  }

  private initElements() {
    // Close button
    document.getElementById('enchanting-close-btn')?.addEventListener('click', () => {
      this.close();
    });

    // Item slot (DragDropManager)
    if (this.itemSlotEl) {
      this.dragDrop.bindSlotPress(this.itemSlotEl, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.enchantedItem,
          (s) => {
            this.enchantedItem = s;
          },
          {
            filter: (s) => this.isEnchantable(s.id),
            onShiftClick: (stack) => this.moveToInventory(stack, () => {
              this.enchantedItem = null;
            })
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(this.itemSlotEl, () => this.enchantedItem);
    }

    // Lapis slot (DragDropManager)
    if (this.lapisSlotEl) {
      this.dragDrop.bindSlotPress(this.lapisSlotEl, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.lapisStack,
          (s) => {
            this.lapisStack = s;
          },
          {
            filter: (s) => s.id === ItemId.LAPIS_LAZULI,
            onShiftClick: (stack) => this.moveToInventory(stack, () => {
              this.lapisStack = null;
            })
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(this.lapisSlotEl, () => this.lapisStack);
    }

    // Generate 27 main inventory slot elements
    if (this.playerSlotsEl) {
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
    }

    // Generate 9 hotbar slot elements
    if (this.hotbarSlotsEl) {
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
  }

  public open(pos?: THREE.Vector3) {
    this.isOpen = true;
    this.tablePos = pos;
    this.dragDrop.setContainerOpen(true);
    this.screenModal.classList.remove('hidden');
    this.player.controls.unlockPointer();

    // If holding an enchantable item, automatically insert it
    const held = this.inventory.getSelectedItem();
    if (held && this.isEnchantable(held.id) && !this.enchantedItem) {
      this.enchantedItem = this.dragDrop.cloneStack(held);
      this.inventory.setSlot(this.inventory.getSelectedSlot(), null);
    }

    this.render();
  }

  public close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dragDrop.setContainerOpen(false);
    this.screenModal.classList.add('hidden');

    // Return enchanted item if still in slot preserving durability & enchantments
    if (this.enchantedItem) {
      this.inventory.addItem(
        this.enchantedItem.id,
        this.enchantedItem.count,
        this.enchantedItem.durability,
        this.enchantedItem.maxDurability,
        this.enchantedItem.enchantments
      );
      this.enchantedItem = null;
    }

    // Return lapis stack if still in slot
    if (this.lapisStack) {
      this.inventory.addItem(
        this.lapisStack.id,
        this.lapisStack.count,
        this.lapisStack.durability,
        this.lapisStack.maxDurability,
        this.lapisStack.enchantments
      );
      this.lapisStack = null;
    }

    this.dragDrop.returnHeldToInventory(this.inventory);
    this.dragDrop.hideTooltip();
    this.player.controls.lockPointer();
  }

  public isEnchantable(itemId: number): boolean {
    const def = ITEM_DEFS[itemId];
    if (!def) return false;
    return !!(def.toolType || def.armorSlot || itemId === ItemId.BOW);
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
    // 1. Lapis Lazuli -> move to lapis slot
    if (stack.id === ItemId.LAPIS_LAZULI) {
      const maxStack = ITEM_DEFS[ItemId.LAPIS_LAZULI]?.maxStack || 64;
      if (!this.lapisStack) {
        this.lapisStack = { ...stack };
        this.inventory.setSlot(slotIndex, null);
        return true;
      } else if (this.lapisStack.count < maxStack) {
        const transfer = Math.min(stack.count, maxStack - this.lapisStack.count);
        this.lapisStack.count += transfer;
        const remaining = stack.count - transfer;
        this.inventory.setSlot(slotIndex, remaining > 0 ? { ...stack, count: remaining } : null);
        return transfer > 0;
      }
    }

    // 2. Enchantable item -> move to enchant item slot if empty
    if (this.isEnchantable(stack.id) && !this.enchantedItem) {
      this.enchantedItem = { ...stack };
      this.inventory.setSlot(slotIndex, null);
      return true;
    }

    // 3. Transfer between hotbar (0-8) and main inventory (9-35)
    const start = slotIndex < 9 ? 9 : 0;
    const end = slotIndex < 9 ? 36 : 9;
    const maxStack = ITEM_DEFS[stack.id]?.maxStack || 64;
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

  public getOptionsForItem(item: ItemStack | null): EnchantOption[] | null {
    if (!item) return null;
    return this.enchantingManager.getOptionsForItem(item, this.tablePos, this.player.world);
  }

  public selectEnchantment(tierIndex: number) {
    if (!this.enchantedItem) return;
    const options = this.getOptionsForItem(this.enchantedItem);
    if (!options || !options[tierIndex]) return;

    const opt = options[tierIndex];
    const ok = this.enchantingManager.applyEnchantmentToStack(
      this.enchantedItem,
      opt,
      this.player,
      this.lapisStack
    );

    if (!ok) {
      return;
    }

    if (this.lapisStack && this.lapisStack.count <= 0) {
      this.lapisStack = null;
    }

    if (this.tablePos) {
      this.enchantingManager.spawnEnchantingParticles(this.tablePos);
    }

    this.render();
  }

  private hasItemEnchantments(item: ItemStack | null): boolean {
    if (!item) return false;
    const legacy = item as ItemStack & { enchanted?: boolean; enchantment?: string };
    return Boolean((item.enchantments && item.enchantments.length > 0) || legacy.enchanted || legacy.enchantment);
  }

  public render() {
    if (!this.isOpen) return;

    // Update XP level badge
    if (this.xpBadgeEl) {
      this.xpBadgeEl.textContent = `Your Level: ${this.player.level}`;
    }

    // Update live bookshelf count
    const bookshelves = this.tablePos
      ? this.enchantingManager.countBookshelves(this.tablePos, this.player.world)
      : 0;
    if (this.bookshelfCountEl) {
      this.bookshelfCountEl.textContent = `Bookshelves: ${bookshelves} / 15`;
    }

    // Render enchanted item slot
    if (this.itemSlotEl) {
      this.dragDrop.renderSlotContent(this.itemSlotEl, this.enchantedItem, this.atlas);
      if (this.hasItemEnchantments(this.enchantedItem)) {
        this.itemSlotEl.classList.add('enchanted-glow');
      } else {
        this.itemSlotEl.classList.remove('enchanted-glow');
      }
    }

    // Render lapis slot
    if (this.lapisSlotEl) {
      this.dragDrop.renderSlotContent(this.lapisSlotEl, this.lapisStack, this.atlas);
    }

    // Render 3 Enchantment Rows
    if (this.optionsContainerEl) {
      this.optionsContainerEl.innerHTML = '';
      const options = this.getOptionsForItem(this.enchantedItem);
      const alreadyEnchanted = this.hasItemEnchantments(this.enchantedItem);

      if (options && options.length > 0 && !alreadyEnchanted) {
        const runes = [
          'ᔑ ʖ ᓵ ↸ ᒷ ⎓ ⊣',
          'ꖌ 󠁬 ᒲ 𝙹 ᑑ ∷',
          '⚍ ⍊ ᑑ ̇/ || ⨅ ᔑ'
        ];

        options.forEach((opt, idx) => {
          const row = document.createElement('div');
          row.className = 'enchant-row';
          const lapisRequired = opt.lapisCost;
          const hasXp = this.player.gameMode === 'creative' || this.player.level >= opt.levelCost;
          const hasLapis =
            this.player.gameMode === 'creative' ||
            (this.lapisStack !== null && this.lapisStack.id === ItemId.LAPIS_LAZULI && this.lapisStack.count >= lapisRequired);
          const canAfford = hasXp && hasLapis;
          if (!canAfford) row.classList.add('disabled');

          const costBadge = document.createElement('div');
          costBadge.className = 'enchant-cost';
          costBadge.textContent = opt.levelCost.toString();

          const infoBox = document.createElement('div');
          infoBox.className = 'enchant-info';

          const runeSpan = document.createElement('div');
          runeSpan.className = 'enchant-runes';
          runeSpan.textContent = `${runes[idx % runes.length]} (${lapisRequired} Lapis)`;

          const nameSpan = document.createElement('div');
          nameSpan.className = 'enchant-name';
          nameSpan.textContent = `${opt.name} - ${opt.description}`;

          infoBox.appendChild(runeSpan);
          infoBox.appendChild(nameSpan);

          row.appendChild(costBadge);
          row.appendChild(infoBox);

          row.addEventListener('click', () => {
            if (canAfford) {
              this.selectEnchantment(idx);
            } else if (!hasLapis) {
              this.player.showToast(`Requires ${lapisRequired} Lapis Lazuli!`);
              this.player.sounds.playClick();
            } else if (!hasXp) {
              this.player.showToast(`Requires Level ${opt.levelCost} XP!`);
              this.player.sounds.playClick();
            }
          });

          this.optionsContainerEl.appendChild(row);
        });
      } else if (alreadyEnchanted && this.enchantedItem) {
        const msg = document.createElement('div');
        msg.className = 'enchant-empty-msg enchanted-text';
        const enchantLabel = this.enchantedItem.enchantments?.length
          ? this.enchantedItem.enchantments.map((e) => `${e.type} ${e.level}`).join(', ')
          : ((this.enchantedItem as ItemStack & { enchantment?: string }).enchantment || 'Magic');
        msg.textContent = `Item is already enchanted with ${enchantLabel}!`;
        this.optionsContainerEl.appendChild(msg);
      } else {
        const msg = document.createElement('div');
        msg.className = 'enchant-empty-msg';
        msg.textContent = 'Place a Tool, Weapon, or Armor + Lapis Lazuli to Enchant';
        this.optionsContainerEl.appendChild(msg);
      }
    }

    // Render player inventory slots
    const renderSlots = (container: HTMLElement | null, start: number, end: number) => {
      if (!container) return;
      for (let i = start; i < end; i++) {
        const slotEl = container.children[i - start] as HTMLElement;
        if (!slotEl) continue;
        this.dragDrop.renderSlotContent(slotEl, this.inventory.getSlot(i), this.atlas);
      }
    };

    renderSlots(this.playerSlotsEl, 9, 36);
    renderSlots(this.hotbarSlotsEl, 0, 9);
  }
}
