import { Player } from '../player/Player';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { CraftingManager, Recipe } from '../gameplay/Crafting';
import { TextureAtlas } from '../textures/TextureAtlas';
import { getItemName, getAllCreativeItems, ITEM_DEFS, Block, ItemId } from '../world/BlockTypes';
import { AdvancementManager } from '../gameplay/Advancements';
import { DragDropManager } from './DragDropManager';

export class InventoryGUI {
  public player: Player;
  public inventory: Inventory;
  public crafting: CraftingManager;
  public atlas: TextureAtlas;
  public dragDrop: DragDropManager;
  public advancements?: AdvancementManager;

  public isOpen: boolean = false;
  public isTableMode: boolean = false; // true if 3x3, false if 2x2 player inventory
  private isRecipeBookOpen: boolean = false;

  private screenModal: HTMLElement;
  private inventoryWindow: HTMLElement;

  private craftGrid2x2El: HTMLElement;
  private craftOutput2x2El: HTMLElement;
  private craftGrid3x3El: HTMLElement;
  private craftOutput3x3El: HTMLElement;

  private section2x2: HTMLElement;
  private section3x3: HTMLElement;

  private mainInventorySlotsEl: HTMLElement;
  private hotbarInventorySlotsEl: HTMLElement;

  private recipeBookBtn: HTMLElement | null;
  private recipeBookPanel: HTMLElement | null;
  private recipeBookList: HTMLElement | null;

  private creativeCatalogPanel: HTMLElement | null;
  private creativeSearchInput: HTMLInputElement | null;
  private creativeCatalogGrid: HTMLElement | null;
  private creativeItems: number[] = [];

  // Internal state for crafting grid slots
  private craftGrid2x2: (ItemStack | null)[] = new Array(4).fill(null);
  private craftGrid3x3: (ItemStack | null)[] = new Array(9).fill(null);
  private craftOutput: ItemStack | null = null;

  constructor(
    player: Player,
    inventory: Inventory,
    crafting: CraftingManager,
    atlas: TextureAtlas,
    dragDrop?: DragDropManager
  ) {
    this.player = player;
    this.inventory = inventory;
    this.crafting = crafting;
    this.atlas = atlas;
    this.dragDrop = dragDrop ?? new DragDropManager(atlas, player.sounds);

    this.screenModal = document.getElementById('inventory-screen')!;
    this.inventoryWindow = document.getElementById('inventory-window')!;

    this.section2x2 = document.getElementById('crafting-2x2-section')!;
    this.section3x3 = document.getElementById('crafting-3x3-section')!;

    this.craftGrid2x2El = document.getElementById('craft-grid-2x2')!;
    this.craftOutput2x2El = document.getElementById('craft-output-2x2')!;
    this.craftGrid3x3El = document.getElementById('craft-grid-3x3')!;
    this.craftOutput3x3El = document.getElementById('craft-output-3x3')!;

    this.mainInventorySlotsEl = document.getElementById('main-inventory-slots')!;
    this.hotbarInventorySlotsEl = document.getElementById('hotbar-inventory-slots')!;

    this.recipeBookBtn = document.getElementById('toggle-recipe-book-btn');
    this.recipeBookPanel = document.getElementById('recipe-book-panel');
    this.recipeBookList = document.getElementById('recipe-book-list');

    this.creativeCatalogPanel = document.getElementById('creative-catalog-panel');
    this.creativeSearchInput = document.getElementById('creative-search-input') as HTMLInputElement | null;
    this.creativeCatalogGrid = document.getElementById('creative-catalog-grid');
    this.creativeItems = getAllCreativeItems();

    this.initElements();
  }

  // Keep compatibility getter for any code referencing draggedStack
  public get draggedStack(): ItemStack | null {
    return this.dragDrop.heldStack;
  }

  public set draggedStack(stack: ItemStack | null) {
    this.dragDrop.heldStack = stack;
  }

  private initElements() {
    // Close button
    document.getElementById('inventory-close-btn')?.addEventListener('click', () => {
      this.close();
    });

    // Recipe book toggle
    this.recipeBookBtn?.addEventListener('click', () => {
      this.isRecipeBookOpen = !this.isRecipeBookOpen;
      this.player.sounds.playClick();
      this.updateRecipeBookVisibility();
      if (this.isRecipeBookOpen) {
        this.renderRecipeBook();
      }
    });

    // Creative search filter
    this.creativeSearchInput?.addEventListener('input', () => {
      this.renderCreativeCatalog();
    });

    // Generate 27 main inventory slot elements
    this.mainInventorySlotsEl.innerHTML = '';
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
            onShiftClick: (stack) => this.handleInventoryShiftClick(i, stack)
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(slot, () => this.inventory.getSlot(i));
      this.mainInventorySlotsEl.appendChild(slot);
    }

    // Generate 9 hotbar slot elements
    this.hotbarInventorySlotsEl.innerHTML = '';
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
            onShiftClick: (stack) => this.handleInventoryShiftClick(i, stack)
          }
        );
        this.render();
      });
      this.dragDrop.bindTooltip(slot, () => this.inventory.getSlot(i));
      this.hotbarInventorySlotsEl.appendChild(slot);
    }

    // 2x2 Crafting slots
    const slots2x2 = this.craftGrid2x2El.querySelectorAll('.craft-slot');
    slots2x2.forEach((el, idx) => {
      const slotEl = el as HTMLElement;
      this.dragDrop.bindSlotPress(slotEl, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.craftGrid2x2[idx],
          (s) => {
            this.craftGrid2x2[idx] = s;
          },
          {
            onShiftClick: (stack) => this.moveStackToInventory(stack, () => {
              this.craftGrid2x2[idx] = null;
            })
          }
        );
        this.updateCraftingOutput(2);
        this.render();
      });
      this.dragDrop.bindTooltip(slotEl, () => this.craftGrid2x2[idx]);
    });

    this.dragDrop.bindSlotPress(this.craftOutput2x2El, (e) => {
      this.dragDrop.handleSlotInteraction(
        e,
        () => (!this.isTableMode ? this.craftOutput : null),
        () => {},
        {
          readOnly: true,
          onPickup: (picked) => {
            this.crafting.consume(this.craftGrid2x2);
            this.awardCraftAdvancements(picked.id);
            this.updateCraftingOutput(2);
          },
          onShiftClick: () => this.handleCraftOutputShiftClick(2)
        }
      );
      this.render();
    });
    this.dragDrop.bindTooltip(this.craftOutput2x2El, () => (!this.isTableMode ? this.craftOutput : null));

    // 3x3 Crafting slots
    const slots3x3 = this.craftGrid3x3El.querySelectorAll('.craft-slot');
    slots3x3.forEach((el, idx) => {
      const slotEl = el as HTMLElement;
      this.dragDrop.bindSlotPress(slotEl, (e) => {
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.craftGrid3x3[idx],
          (s) => {
            this.craftGrid3x3[idx] = s;
          },
          {
            onShiftClick: (stack) => this.moveStackToInventory(stack, () => {
              this.craftGrid3x3[idx] = null;
            })
          }
        );
        this.updateCraftingOutput(3);
        this.render();
      });
      this.dragDrop.bindTooltip(slotEl, () => this.craftGrid3x3[idx]);
    });

    this.dragDrop.bindSlotPress(this.craftOutput3x3El, (e) => {
      this.dragDrop.handleSlotInteraction(
        e,
        () => (this.isTableMode ? this.craftOutput : null),
        () => {},
        {
          readOnly: true,
          onPickup: (picked) => {
            this.crafting.consume(this.craftGrid3x3);
            this.awardCraftAdvancements(picked.id);
            this.updateCraftingOutput(3);
          },
          onShiftClick: () => this.handleCraftOutputShiftClick(3)
        }
      );
      this.render();
    });
    this.dragDrop.bindTooltip(this.craftOutput3x3El, () => (this.isTableMode ? this.craftOutput : null));

    // Armor slots in player view
    const slotTypes: ('helmet' | 'chestplate' | 'leggings' | 'boots')[] = ['helmet', 'chestplate', 'leggings', 'boots'];
    const armorEls = document.querySelectorAll('.armor-slot');
    armorEls.forEach((el, idx) => {
      const slotEl = el as HTMLElement;
      const requiredType = slotTypes[idx];
      this.dragDrop.bindSlotPress(slotEl, (e) => {
        const hadArmor = this.inventory.getArmorSlot(idx);
        this.dragDrop.handleSlotInteraction(
          e,
          () => this.inventory.getArmorSlot(idx),
          (s) => {
            this.inventory.setArmorSlot(idx, s ? { ...this.dragDrop.cloneStack(s), count: 1 } : null);
          },
          {
            filter: (s) => ITEM_DEFS[s.id]?.armorSlot === requiredType,
            onShiftClick: (stack) => this.moveStackToInventory(stack, () => {
              this.inventory.setArmorSlot(idx, null);
            })
          }
        );
        const nowArmor = this.inventory.getArmorSlot(idx);
        if (!hadArmor && nowArmor) {
          this.player.sounds.playArmorEquip();
        }
        this.render();
      });
      this.dragDrop.bindTooltip(slotEl, () => this.inventory.getArmorSlot(idx));
    });
  }

  public open(isTable: boolean = false) {
    this.isOpen = true;
    this.isTableMode = isTable;
    this.dragDrop.setContainerOpen(true);
    this.player.controls.unlockPointer();
    this.screenModal.classList.remove('hidden');

    this.advancements?.award('taking_inventory');

    if (this.isTableMode) {
      this.section2x2.classList.add('hidden');
      this.section3x3.classList.remove('hidden');
    } else {
      this.section2x2.classList.remove('hidden');
      this.section3x3.classList.add('hidden');
    }

    this.updateCraftingOutput(this.isTableMode ? 3 : 2);
    this.updateRecipeBookVisibility();
    this.updateCreativeCatalogVisibility();
    this.render();
  }

  public close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dragDrop.setContainerOpen(false);
    this.screenModal.classList.add('hidden');

    // Return any items in crafting grids to inventory preserving metadata
    this.returnGridToInventory(this.craftGrid2x2);
    this.returnGridToInventory(this.craftGrid3x3);
    this.craftOutput = null;

    // Return held stack preserving metadata
    this.dragDrop.returnHeldToInventory(this.inventory);
    this.dragDrop.hideTooltip();

    this.player.controls.lockPointer();
  }

  public toggle(isTable: boolean = false) {
    if (this.isOpen) this.close();
    else this.open(isTable);
  }

  private returnGridToInventory(grid: (ItemStack | null)[]) {
    for (let i = 0; i < grid.length; i++) {
      const item = grid[i];
      if (item) {
        this.inventory.addItem(
          item.id,
          item.count,
          item.durability,
          item.maxDurability,
          item.enchantments
        );
        grid[i] = null;
      }
    }
  }

  private moveStackToInventory(stack: ItemStack, clearSource: () => void): boolean {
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

  private handleInventoryShiftClick(slotIndex: number, currentSlot: ItemStack): boolean {
    const def = ITEM_DEFS[currentSlot.id];

    // If armor piece in main or hotbar, try equipping to empty armor slot first
    if (def?.armorSlot) {
      const armorSlotMap: Record<string, number> = {
        helmet: 0,
        chestplate: 1,
        leggings: 2,
        boots: 3
      };
      const armorIdx = armorSlotMap[def.armorSlot];
      if (armorIdx !== undefined) {
        const currentArmor = this.inventory.getArmorSlot(armorIdx);
        if (!currentArmor) {
          this.inventory.setArmorSlot(armorIdx, { ...currentSlot, count: 1 });
          if (currentSlot.count > 1) {
            this.inventory.setSlot(slotIndex, { ...currentSlot, count: currentSlot.count - 1 });
          } else {
            this.inventory.setSlot(slotIndex, null);
          }
          this.player.sounds.playArmorEquip();
          return true;
        }
      }
    }

    const targetRangeStart = slotIndex < 9 ? 9 : 0;
    const targetRangeEnd = slotIndex < 9 ? 36 : 9;
    const maxStack = def?.maxStack || 64;
    let remaining = currentSlot.count;

    // 1. Merge into existing matching stacks (only if non-tool and unenchanted)
    if (maxStack > 1 && currentSlot.durability === undefined && (!currentSlot.enchantments || currentSlot.enchantments.length === 0)) {
      for (let target = targetRangeStart; target < targetRangeEnd && remaining > 0; target++) {
        const existing = this.inventory.getSlot(target);
        if (
          existing &&
          existing.id === currentSlot.id &&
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

    // 2. Move into empty slots
    if (remaining > 0) {
      for (let target = targetRangeStart; target < targetRangeEnd; target++) {
        if (!this.inventory.getSlot(target)) {
          this.inventory.setSlot(target, { ...currentSlot, count: remaining });
          remaining = 0;
          break;
        }
      }
    }

    if (remaining === 0) {
      this.inventory.setSlot(slotIndex, null);
      return true;
    } else if (remaining < currentSlot.count) {
      this.inventory.setSlot(slotIndex, { ...currentSlot, count: remaining });
      return true;
    }
    return false;
  }

  private handleCraftOutputShiftClick(size: 2 | 3): boolean {
    const grid = size === 2 ? this.craftGrid2x2 : this.craftGrid3x3;
    let craftedAny = false;
    while (this.craftOutput) {
      const curOut = this.craftOutput;
      const added = this.inventory.addItem(
        curOut.id,
        curOut.count,
        curOut.durability,
        curOut.maxDurability,
        curOut.enchantments
      );
      if (!added) break;
      craftedAny = true;
      this.crafting.consume(grid);
      this.awardCraftAdvancements(curOut.id);
      this.updateCraftingOutput(size);
    }
    if (craftedAny) {
      this.player.sounds.playPop();
    }
    return craftedAny;
  }

  private awardCraftAdvancements(itemId: number) {
    if (itemId === Block.CRAFTING_TABLE) {
      this.advancements?.award('benchmarking');
    } else if (
      itemId === ItemId.WOODEN_PICKAXE ||
      itemId === ItemId.STONE_PICKAXE ||
      itemId === ItemId.IRON_PICKAXE ||
      itemId === ItemId.DIAMOND_PICKAXE
    ) {
      this.advancements?.award('time_to_mine');
    } else if (
      itemId === ItemId.WOODEN_SWORD ||
      itemId === ItemId.STONE_SWORD ||
      itemId === ItemId.IRON_SWORD ||
      itemId === ItemId.DIAMOND_SWORD
    ) {
      this.advancements?.award('time_to_strike');
    }
  }

  private updateCraftingOutput(size: 2 | 3) {
    const grid = size === 2 ? this.craftGrid2x2 : this.craftGrid3x3;
    this.craftOutput = this.crafting.evaluate(grid, size);
  }

  private updateRecipeBookVisibility() {
    if (!this.recipeBookPanel) return;
    if (this.isRecipeBookOpen) {
      this.recipeBookPanel.classList.remove('hidden');
    } else {
      this.recipeBookPanel.classList.add('hidden');
    }
  }

  private renderRecipeBook() {
    if (!this.recipeBookList) return;
    this.recipeBookList.innerHTML = '';

    const gridSize = this.isTableMode ? 3 : 2;
    const maxSlots = gridSize * gridSize;
    const recipes = this.crafting.getAllRecipes();

    const eligible = recipes
      .filter((recipe) => {
        if (recipe.shapeless) {
          const ingredientCount = recipe.pattern.filter((id) => id !== null).length;
          return ingredientCount <= maxSlots;
        }
        return recipe.width <= gridSize && recipe.height <= gridSize;
      })
      .map((recipe) => ({
        recipe,
        craftable: this.crafting.canCraftRecipe(recipe, this.inventory)
      }))
      .sort((a, b) => Number(b.craftable) - Number(a.craftable));

    for (const { recipe, craftable } of eligible) {
      const itemEl = document.createElement('div');
      itemEl.className = `recipe-book-item ${craftable ? 'craftable' : 'uncraftable'}`;
      const outputName = getItemName(recipe.output.id);
      itemEl.title = `${outputName} (${recipe.output.count}x)${craftable ? ' — Click to fill grid' : ' — Missing ingredients'}`;
      if (!craftable) {
        itemEl.style.opacity = '0.55';
      }

      const icon = document.createElement('img');
      icon.className = 'slot-icon';
      icon.src = this.atlas.getItemIconDataUrl(recipe.output.id);
      icon.alt = outputName;
      itemEl.appendChild(icon);

      const label = document.createElement('span');
      label.textContent =
        recipe.output.count > 1 ? `${outputName} x${recipe.output.count}` : outputName;
      itemEl.appendChild(label);

      const previewStack: ItemStack = { id: recipe.output.id, count: recipe.output.count };
      this.dragDrop.bindTooltip(itemEl, () => previewStack);

      if (craftable) {
        itemEl.addEventListener('click', () => {
          this.autoFillRecipe(recipe);
        });
      }

      this.recipeBookList.appendChild(itemEl);
    }
  }

  private autoFillRecipe(recipe: Recipe) {
    const size: 2 | 3 = this.isTableMode ? 3 : 2;
    const maxSlots = size * size;
    const nonNullIngredients = recipe.pattern.filter((id): id is number => id !== null);

    if (recipe.shapeless) {
      if (nonNullIngredients.length > maxSlots) return;
    } else if (recipe.width > size || recipe.height > size) {
      return;
    }

    const grid = size === 2 ? this.craftGrid2x2 : this.craftGrid3x3;

    // Return existing items in active grid before placing recipe
    this.returnGridToInventory(grid);

    if (!this.crafting.canCraftRecipe(recipe, this.inventory)) {
      this.updateCraftingOutput(size);
      this.render();
      return;
    }

    if (recipe.shapeless) {
      for (let i = 0; i < nonNullIngredients.length; i++) {
        const reqId = nonNullIngredients[i];
        if (this.inventory.removeItem(reqId, 1)) {
          grid[i] = { id: reqId, count: 1 };
        }
      }
    } else {
      for (let ry = 0; ry < recipe.height; ry++) {
        for (let rx = 0; rx < recipe.width; rx++) {
          const reqId = recipe.pattern[ry * recipe.width + rx];
          if (reqId !== null) {
            if (this.inventory.removeItem(reqId, 1)) {
              const targetIdx = ry * size + rx;
              grid[targetIdx] = { id: reqId, count: 1 };
            }
          }
        }
      }
    }

    this.player.sounds.playClick();
    this.updateCraftingOutput(size);
    this.render();
  }

  private updateCreativeCatalogVisibility() {
    if (!this.creativeCatalogPanel) return;
    if (this.player.gameMode === 'creative') {
      this.creativeCatalogPanel.classList.remove('hidden');
      this.renderCreativeCatalog();
    } else {
      this.creativeCatalogPanel.classList.add('hidden');
    }
  }

  private renderCreativeCatalog() {
    if (!this.creativeCatalogGrid || this.player.gameMode !== 'creative') return;
    const query = (this.creativeSearchInput?.value || '').trim().toLowerCase();
    this.creativeCatalogGrid.innerHTML = '';

    for (const itemId of this.creativeItems) {
      const name = getItemName(itemId);
      if (query && !name.toLowerCase().includes(query)) continue;

      const slot = document.createElement('div');
      slot.className = 'slot creative-item-slot';
      slot.title = name;

      const stack: ItemStack = { id: itemId, count: 1 };
      const maxDur = ITEM_DEFS[itemId]?.maxDurability;
      if (maxDur !== undefined) {
        stack.durability = maxDur;
        stack.maxDurability = maxDur;
      }

      this.dragDrop.renderSlotContent(slot, stack, this.atlas);
      this.dragDrop.bindTooltip(slot, () => stack);

      this.dragDrop.bindSlotPress(slot, (e) => {
        e.preventDefault();
        this.player.sounds.playClick();

        const maxStack = ITEM_DEFS[itemId]?.maxStack || 64;
        const isSplit = e.button === 2 || this.dragDrop.touchActionMode === 'split';
        const isQuick = e.shiftKey || this.dragDrop.touchActionMode === 'quick';
        const giveCount = isSplit ? 1 : maxStack;
        const created: ItemStack = { id: itemId, count: giveCount };
        if (maxDur !== undefined) {
          created.durability = maxDur;
          created.maxDurability = maxDur;
        }

        if (isQuick) {
          this.inventory.addItem(
            created.id,
            created.count,
            created.durability,
            created.maxDurability
          );
        } else if (!this.dragDrop.heldStack) {
          this.dragDrop.heldStack = created;
        } else if (
          this.dragDrop.heldStack.id === itemId &&
          this.dragDrop.heldStack.durability === undefined
        ) {
          this.dragDrop.heldStack.count = Math.min(maxStack, this.dragDrop.heldStack.count + giveCount);
        } else {
          this.dragDrop.heldStack = created;
        }

        this.dragDrop.updateDraggedPreview();
        this.render();
      });

      this.creativeCatalogGrid.appendChild(slot);
    }
  }

  private getArmorPalette(itemId: number): { main: string; shade: string } {
    if (
      itemId === ItemId.DIAMOND_HELMET ||
      itemId === ItemId.DIAMOND_CHESTPLATE ||
      itemId === ItemId.DIAMOND_LEGGINGS ||
      itemId === ItemId.DIAMOND_BOOTS
    ) {
      return { main: '#4ce8e0', shade: '#1fa2a8' };
    }
    if (
      itemId === ItemId.GOLDEN_HELMET ||
      itemId === ItemId.GOLDEN_CHESTPLATE ||
      itemId === ItemId.GOLDEN_LEGGINGS ||
      itemId === ItemId.GOLDEN_BOOTS
    ) {
      return { main: '#f8d23b', shade: '#b58414' };
    }
    if (
      itemId === ItemId.NETHERITE_HELMET ||
      itemId === ItemId.NETHERITE_CHESTPLATE ||
      itemId === ItemId.NETHERITE_LEGGINGS ||
      itemId === ItemId.NETHERITE_BOOTS
    ) {
      return { main: '#524950', shade: '#2f282d' };
    }
    if (
      itemId === ItemId.LEATHER_HELMET ||
      itemId === ItemId.LEATHER_CHESTPLATE ||
      itemId === ItemId.LEATHER_LEGGINGS ||
      itemId === ItemId.LEATHER_BOOTS
    ) {
      return { main: '#965a34', shade: '#663a1d' };
    }
    return { main: '#d8dfe8', shade: '#8d99a8' };
  }

  private updatePlayerPaperdoll() {
    const previewEl = document.getElementById('player-avatar-preview');
    if (!previewEl) return;

    const partIds = [
      'paperdoll-helmet',
      'paperdoll-chestplate',
      'paperdoll-leggings',
      'paperdoll-boots'
    ];
    let anyEnchanted = false;

    for (let idx = 0; idx < 4; idx++) {
      const group = document.getElementById(partIds[idx]);
      if (!group) continue;
      const armor = this.inventory.getArmorSlot(idx);
      if (!armor) {
        group.style.display = 'none';
        continue;
      }

      group.style.display = '';
      const palette = this.getArmorPalette(armor.id);
      group.querySelectorAll<SVGElement>('[data-armor-tone="main"]').forEach((el) => {
        el.setAttribute('fill', palette.main);
      });
      group.querySelectorAll<SVGElement>('[data-armor-tone="shade"]').forEach((el) => {
        el.setAttribute('fill', palette.shade);
      });

      const rich = armor as ItemStack & { enchanted?: boolean; enchantment?: string };
      const isEnch = Boolean(
        (rich.enchantments && rich.enchantments.length > 0) ||
        rich.enchanted ||
        rich.enchantment
      );
      if (isEnch) anyEnchanted = true;
      group.classList.toggle('paperdoll-enchanted', isEnch);
    }

    previewEl.classList.toggle('has-enchanted-armor', anyEnchanted);

    const heldEl = document.getElementById('paperdoll-held-item');
    const heldImg = document.getElementById('paperdoll-held-img') as HTMLImageElement | null;
    if (heldEl && heldImg) {
      const held = this.inventory.getSelectedItem();
      if (held) {
        heldImg.src = this.atlas.getItemIconDataUrl(held.id);
        heldImg.alt = getItemName(held.id);
        heldEl.classList.remove('hidden');
      } else {
        heldEl.classList.add('hidden');
      }
    }
  }

  public render() {
    if (!this.isOpen) return;

    // 1. Render main inventory slots (9-35)
    const mainSlotEls = this.mainInventorySlotsEl.querySelectorAll('.slot');
    mainSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx + 9), this.atlas);
    });

    // 2. Render hotbar inventory slots (0-8)
    const hotbarSlotEls = this.hotbarInventorySlotsEl.querySelectorAll('.slot');
    hotbarSlotEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getSlot(idx), this.atlas);
    });

    // 3. Render 2x2 or 3x3 craft grid
    if (!this.isTableMode) {
      const craftEls = this.craftGrid2x2El.querySelectorAll('.craft-slot');
      craftEls.forEach((el, idx) => {
        this.dragDrop.renderSlotContent(el as HTMLElement, this.craftGrid2x2[idx], this.atlas);
      });
      this.dragDrop.renderSlotContent(this.craftOutput2x2El, this.craftOutput, this.atlas);
    } else {
      const craftEls = this.craftGrid3x3El.querySelectorAll('.craft-slot');
      craftEls.forEach((el, idx) => {
        this.dragDrop.renderSlotContent(el as HTMLElement, this.craftGrid3x3[idx], this.atlas);
      });
      this.dragDrop.renderSlotContent(this.craftOutput3x3El, this.craftOutput, this.atlas);
    }

    // 4. Render armor slots (0: Helmet, 1: Chestplate, 2: Leggings, 3: Boots) & Paperdoll
    const armorEls = document.querySelectorAll('.armor-slot');
    armorEls.forEach((el, idx) => {
      this.dragDrop.renderSlotContent(el as HTMLElement, this.inventory.getArmorSlot(idx), this.atlas);
    });
    this.updatePlayerPaperdoll();

    // 5. Refresh recipe book if open
    if (this.isRecipeBookOpen) {
      this.renderRecipeBook();
    }

    // 6. Keep creative catalog visibility synced with current game mode
    if (this.creativeCatalogPanel) {
      const isCreative = this.player.gameMode === 'creative';
      const isHidden = this.creativeCatalogPanel.classList.contains('hidden');
      if (isCreative && isHidden) {
        this.updateCreativeCatalogVisibility();
      } else if (!isCreative && !isHidden) {
        this.creativeCatalogPanel.classList.add('hidden');
      }
    }
  }
}
