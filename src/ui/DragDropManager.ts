import { ItemStack, Inventory } from '../gameplay/Inventory';
import { TextureAtlas } from '../textures/TextureAtlas';
import { SoundManager } from '../audio/SoundManager';
import { getItemName, ITEM_DEFS, ItemId, ItemEnchantment } from '../world/BlockTypes';

export type RichItemStack = ItemStack & {
  enchantments?: ItemEnchantment[];
  enchanted?: boolean;
  enchantment?: string;
};

export interface SlotInteractionOptions {
  readOnly?: boolean;
  filter?: (stack: ItemStack) => boolean;
  onPickup?: (stack: ItemStack) => void;
  onShiftClick?: (stack: ItemStack) => boolean;
}

const ROMAN_NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

function formatEnchantmentName(ench: ItemEnchantment): string {
  const words = ench.type
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const numeral = ROMAN_NUMERALS[ench.level] || ench.level.toString();
  return `${words.join(' ')} ${numeral}`;
}

function isStackEnchanted(stack: RichItemStack | null | undefined): boolean {
  if (!stack) return false;
  return Boolean(
    (stack.enchantments && stack.enchantments.length > 0) ||
    stack.enchanted ||
    stack.enchantment
  );
}

export type TouchActionMode = 'tap' | 'quick' | 'split';

export class DragDropManager {
  public atlas: TextureAtlas;
  public sounds: SoundManager;
  public heldStack: ItemStack | null = null;
  public touchActionMode: TouchActionMode = 'tap';

  private isContainerOpen: boolean = false;
  private draggedItemEl: HTMLElement | null = null;
  private tooltipEl: HTMLElement | null = null;
  private tooltipGetters: WeakMap<HTMLElement, () => ItemStack | null> = new WeakMap();
  private boundTooltipEls: WeakSet<HTMLElement> = new WeakSet();
  private lastMouseX: number = 0;
  private lastMouseY: number = 0;
  private touchTooltipTimer: number | null = null;
  private activeSourceSlotEl: HTMLElement | null = null;

  constructor(atlas: TextureAtlas, sounds: SoundManager) {
    this.atlas = atlas;
    this.sounds = sounds;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.draggedItemEl = document.getElementById('dragged-item');
      this.tooltipEl = document.getElementById('mc-tooltip');

      window.addEventListener('mousemove', (e: MouseEvent) => {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        if (this.isContainerOpen && this.heldStack) {
          this.positionDraggedEl(e.clientX, e.clientY);
        }
      });

      window.addEventListener('pointermove', (e: PointerEvent) => {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        if (this.isContainerOpen && this.heldStack) {
          this.positionDraggedEl(e.clientX, e.clientY);
        }
      }, { passive: true });

      const updateFromTouch = (e: TouchEvent) => {
        const touch = e.touches[0] || e.changedTouches[0];
        if (!touch) return;
        this.lastMouseX = touch.clientX;
        this.lastMouseY = touch.clientY;
        if (this.isContainerOpen && this.heldStack) {
          this.positionDraggedEl(touch.clientX, touch.clientY);
        }
      };
      window.addEventListener('touchstart', updateFromTouch, { passive: true });
      window.addEventListener('touchmove', updateFromTouch, { passive: true });

      // Global delegation for Touch Action Mode Switch pills across Inventory, Furnace, Chest, Enchanting
      document.addEventListener('click', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        const pill = target?.closest?.('.touch-mode-pill[data-touch-action-mode]') as HTMLElement | null;
        if (!pill) return;
        const mode = pill.dataset.touchActionMode as TouchActionMode | undefined;
        if (mode === 'tap' || mode === 'quick' || mode === 'split') {
          e.preventDefault();
          e.stopPropagation();
          this.setTouchActionMode(mode);
          this.sounds.playClick();
        }
      });
    }
  }

  public setTouchActionMode(mode: TouchActionMode): void {
    this.touchActionMode = mode;
    if (typeof document === 'undefined') return;
    const pills = document.querySelectorAll('.touch-mode-pill[data-touch-action-mode]');
    pills.forEach((el) => {
      const pill = el as HTMLElement;
      pill.classList.toggle('active', pill.dataset.touchActionMode === mode);
    });
  }

  public bindSlotPress(
    el: HTMLElement,
    handler: (e: PointerEvent | MouseEvent) => void
  ): void {
    let lastPointerDownAt = 0;
    const hasPointerEvent = typeof window !== 'undefined' && 'PointerEvent' in window;
    if (hasPointerEvent) {
      el.addEventListener('pointerdown', (e: PointerEvent) => {
        lastPointerDownAt = performance.now();
        handler(e);
      });
      el.addEventListener('mousedown', (e: MouseEvent) => {
        if (performance.now() - lastPointerDownAt < 450) return;
        handler(e);
      });
    } else {
      el.addEventListener('mousedown', (e: MouseEvent) => {
        handler(e);
      });
    }
  }

  private clearTouchSourceHighlight(): void {
    if (this.activeSourceSlotEl) {
      this.activeSourceSlotEl.classList.remove('touch-source-slot');
      this.activeSourceSlotEl = null;
    }
  }

  public setContainerOpen(open: boolean): void {
    this.isContainerOpen = open;
    if (!open) {
      this.hideTooltip();
      this.clearTouchSourceHighlight();
    }
    this.updateDraggedPreview();
  }

  public cloneStack(stack: ItemStack, countOverride?: number): RichItemStack {
    const rich = stack as RichItemStack;
    const copy: RichItemStack = {
      id: rich.id,
      count: countOverride !== undefined ? countOverride : rich.count
    };
    if (rich.durability !== undefined) copy.durability = rich.durability;
    if (rich.maxDurability !== undefined) copy.maxDurability = rich.maxDurability;
    if (rich.enchantments && rich.enchantments.length > 0) {
      copy.enchantments = rich.enchantments.map((e) => ({ ...e }));
    }
    if (rich.enchanted !== undefined) copy.enchanted = rich.enchanted;
    if (rich.enchantment !== undefined) copy.enchantment = rich.enchantment;
    return copy;
  }

  private areEnchantmentsEqual(a: RichItemStack, b: RichItemStack): boolean {
    const aEnch = isStackEnchanted(a);
    const bEnch = isStackEnchanted(b);
    if (!aEnch && !bEnch) return true;
    if (aEnch !== bEnch) return false;
    if ((a.enchantment || '') !== (b.enchantment || '')) return false;
    const arrA = a.enchantments || [];
    const arrB = b.enchantments || [];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i++) {
      if (arrA[i].type !== arrB[i].type || arrA[i].level !== arrB[i].level) return false;
    }
    return true;
  }

  private canStackMerge(a: ItemStack, b: ItemStack): boolean {
    if (a.id !== b.id) return false;
    const maxStack = ITEM_DEFS[a.id]?.maxStack || 64;
    if (maxStack <= 1) return false;
    if (a.durability !== b.durability || a.maxDurability !== b.maxDurability) return false;
    return this.areEnchantmentsEqual(a as RichItemStack, b as RichItemStack);
  }

  public handleSlotInteraction(
    e: MouseEvent | PointerEvent,
    getter: () => ItemStack | null,
    setter: (s: ItemStack | null) => void,
    options?: SlotInteractionOptions
  ): void {
    e.preventDefault();
    const isTouch = 'pointerType' in e && e.pointerType === 'touch';

    if (e.clientX > 0 || e.clientY > 0) {
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    } else if (e.currentTarget instanceof HTMLElement) {
      const rect = e.currentTarget.getBoundingClientRect();
      this.lastMouseX = rect.left + rect.width * 0.5;
      this.lastMouseY = rect.top + rect.height * 0.5;
    }

    const current = getter();
    const useQuick =
      e.shiftKey ||
      (this.touchActionMode === 'quick' && !this.heldStack && (e.button === 0 || isTouch));
    const useSplit =
      e.button === 2 ||
      (this.touchActionMode === 'split' && (e.button === 0 || isTouch));

    // Shift+Click or Quick Move mode transfer
    if (useQuick) {
      if (current && options?.onShiftClick) {
        const snapshot = this.cloneStack(current);
        const beforeRef = current;
        if (options.onShiftClick(snapshot)) {
          if (!options.readOnly && getter() === beforeRef) {
            setter(null);
          }
          this.sounds.playClick();
          this.hideTooltip();
        }
      }
      this.clearTouchSourceHighlight();
      this.updateDraggedPreview();
      return;
    }

    if (options?.readOnly) {
      // Read-only output slots (e.g. crafting output, furnace output)
      if (!current) {
        this.updateDraggedPreview();
        return;
      }
      if (!this.heldStack) {
        const picked = this.cloneStack(current);
        this.heldStack = picked;
        options.onPickup?.(this.cloneStack(picked));
        this.sounds.playPop();
      } else if (this.canStackMerge(this.heldStack, current)) {
        const max = ITEM_DEFS[current.id]?.maxStack || 64;
        if (this.heldStack.count + current.count <= max) {
          this.heldStack.count += current.count;
          options.onPickup?.(this.cloneStack(current));
          this.sounds.playPop();
        }
      }
      if (isTouch && this.heldStack && e.currentTarget instanceof HTMLElement) {
        this.showTouchTooltip(e.currentTarget, this.heldStack, 1400);
      } else {
        this.hideTooltip();
      }
      this.updateDraggedPreview();
      return;
    }

    if (!useSplit && (e.button === 0 || isTouch)) {
      // Left click / Tap: pick up, place, merge, or swap
      if (!this.heldStack) {
        if (current) {
          const picked = this.cloneStack(current);
          this.heldStack = picked;
          setter(null);
          options?.onPickup?.(this.cloneStack(picked));
          this.sounds.playClick();
          if (isTouch && e.currentTarget instanceof HTMLElement) {
            this.clearTouchSourceHighlight();
            this.activeSourceSlotEl = e.currentTarget;
            e.currentTarget.classList.add('touch-source-slot');
            this.showTouchTooltip(e.currentTarget, picked, 1400);
          }
        }
      } else {
        if (options?.filter && !options.filter(this.heldStack)) {
          this.updateDraggedPreview();
          return;
        }
        if (!current) {
          setter(this.cloneStack(this.heldStack));
          this.heldStack = null;
          this.sounds.playClick();
        } else if (this.canStackMerge(current, this.heldStack)) {
          const max = ITEM_DEFS[current.id]?.maxStack || 64;
          const transfer = Math.min(this.heldStack.count, max - current.count);
          if (transfer > 0) {
            setter(this.cloneStack(current, current.count + transfer));
            this.heldStack.count -= transfer;
            if (this.heldStack.count <= 0) {
              this.heldStack = null;
            }
            this.sounds.playClick();
          }
        } else {
          // Swap stacks
          const tmp = this.cloneStack(current);
          setter(this.cloneStack(this.heldStack));
          this.heldStack = tmp;
          this.sounds.playClick();
          if (isTouch && e.currentTarget instanceof HTMLElement) {
            this.clearTouchSourceHighlight();
            this.activeSourceSlotEl = e.currentTarget;
            e.currentTarget.classList.add('touch-source-slot');
            this.showTouchTooltip(e.currentTarget, tmp, 1400);
          }
        }
      }
    } else if (useSplit) {
      // Right click or Split Half mode: half-split when empty hand, or place 1 item when holding
      if (!this.heldStack) {
        if (current) {
          const half = Math.ceil(current.count / 2);
          const remainder = current.count - half;
          this.heldStack = this.cloneStack(current, half);
          setter(remainder > 0 ? this.cloneStack(current, remainder) : null);
          options?.onPickup?.(this.cloneStack(this.heldStack));
          this.sounds.playClick();
          if (isTouch && e.currentTarget instanceof HTMLElement) {
            this.clearTouchSourceHighlight();
            this.activeSourceSlotEl = e.currentTarget;
            e.currentTarget.classList.add('touch-source-slot');
            this.showTouchTooltip(e.currentTarget, this.heldStack, 1400);
          }
        }
      } else {
        if (options?.filter && !options.filter(this.heldStack)) {
          this.updateDraggedPreview();
          return;
        }
        if (!current) {
          setter(this.cloneStack(this.heldStack, 1));
          this.heldStack.count -= 1;
          if (this.heldStack.count <= 0) {
            this.heldStack = null;
          }
          this.sounds.playClick();
        } else if (this.canStackMerge(current, this.heldStack)) {
          const max = ITEM_DEFS[current.id]?.maxStack || 64;
          if (current.count < max) {
            setter(this.cloneStack(current, current.count + 1));
            this.heldStack.count -= 1;
            if (this.heldStack.count <= 0) {
              this.heldStack = null;
            }
            this.sounds.playClick();
          }
        }
      }
    }

    if (!this.heldStack) {
      this.clearTouchSourceHighlight();
    }
    if (!isTouch && this.heldStack) {
      this.hideTooltip();
    }
    this.updateDraggedPreview();
  }

  public bindTooltip(el: HTMLElement, getter: () => ItemStack | null): void {
    this.tooltipGetters.set(el, getter);
    if (this.boundTooltipEls.has(el)) return;
    this.boundTooltipEls.add(el);

    el.addEventListener('mouseenter', (e: MouseEvent) => {
      const stack = this.tooltipGetters.get(el)?.();
      if (stack && !this.heldStack) {
        this.showTooltip(e, stack);
      } else {
        this.hideTooltip();
      }
    });

    el.addEventListener('mousemove', (e: MouseEvent) => {
      const stack = this.tooltipGetters.get(el)?.();
      if (stack && !this.heldStack) {
        this.showTooltip(e, stack);
      } else {
        this.hideTooltip();
      }
    });

    el.addEventListener('mouseleave', () => {
      this.hideTooltip();
    });

    if (typeof window !== 'undefined' && 'PointerEvent' in window) {
      el.addEventListener('pointerdown', (e: PointerEvent) => {
        if (e.pointerType !== 'touch') return;
        const stack = this.tooltipGetters.get(el)?.();
        if (stack && !this.heldStack) {
          this.showTouchTooltip(el, stack, 1600);
        }
      });
    }
  }

  public showTouchTooltip(el: HTMLElement, item: ItemStack, durationMs: number = 1500): void {
    const rect = el.getBoundingClientRect();
    const fakeCoords = {
      clientX: Math.round(rect.left + rect.width * 0.5 - 60),
      clientY: Math.max(12, Math.round(rect.top - 58))
    } as MouseEvent;
    this.showTooltip(fakeCoords, item);
    if (this.touchTooltipTimer !== null) {
      clearTimeout(this.touchTooltipTimer);
    }
    this.touchTooltipTimer = window.setTimeout(() => {
      this.touchTooltipTimer = null;
      this.hideTooltip();
    }, durationMs);
  }

  public renderSlotContent(el: HTMLElement, stack: ItemStack | null, atlas: TextureAtlas): void {
    el.innerHTML = '';
    el.classList.remove('enchanted-glow');
    if (!stack) return;

    const rich = stack as RichItemStack;
    const img = document.createElement('img');
    img.className = 'slot-icon';
    img.src = atlas.getItemIconDataUrl(rich.id);
    img.alt = getItemName(rich.id);
    el.appendChild(img);

    if (rich.count > 1) {
      const countSpan = document.createElement('span');
      countSpan.className = 'slot-count';
      countSpan.textContent = rich.count.toString();
      el.appendChild(countSpan);
    }

    if (rich.durability !== undefined && rich.maxDurability !== undefined && rich.durability < rich.maxDurability) {
      const durPercent = Math.max(0, Math.min(1, rich.durability / rich.maxDurability));
      const durBarContainer = document.createElement('div');
      durBarContainer.className = 'durability-bar-container';
      const durBarFill = document.createElement('div');
      durBarFill.className = 'durability-bar-fill';
      durBarFill.style.width = `${durPercent * 100}%`;
      if (durPercent > 0.5) durBarFill.style.backgroundColor = '#55ff55';
      else if (durPercent > 0.2) durBarFill.style.backgroundColor = '#ffff55';
      else durBarFill.style.backgroundColor = '#ff5555';
      durBarContainer.appendChild(durBarFill);
      el.appendChild(durBarContainer);
    }

    if (isStackEnchanted(rich)) {
      el.classList.add('enchanted-glow');
    }
  }

  public returnHeldToInventory(inventory: Inventory): void {
    if (!this.heldStack) return;

    const stack = this.cloneStack(this.heldStack) as RichItemStack;
    const itemDef = ITEM_DEFS[stack.id];
    const maxStack = itemDef?.maxStack || 64;
    const hasCustomMetadata =
      isStackEnchanted(stack) ||
      stack.durability !== undefined ||
      maxStack === 1;

    if (hasCustomMetadata) {
      // Place directly in an empty slot so enchantments and durability are preserved intact
      let placed = false;
      for (let i = 0; i < Inventory.TOTAL_SIZE; i++) {
        if (!inventory.getSlot(i)) {
          inventory.setSlot(i, stack);
          placed = true;
          break;
        }
      }
      if (!placed) {
        inventory.addItem(stack.id, stack.count, stack.durability, stack.maxDurability);
      }
    } else {
      inventory.addItem(stack.id, stack.count, stack.durability, stack.maxDurability);
    }

    this.heldStack = null;
    this.clearTouchSourceHighlight();
    this.hideTooltip();
    this.updateDraggedPreview();
  }

  public showTooltip(e: MouseEvent, item: ItemStack): void {
    if (!this.tooltipEl) this.tooltipEl = document.getElementById('mc-tooltip');
    if (!this.tooltipEl) return;

    const titleEl = document.getElementById('tooltip-title');
    const statEl = document.getElementById('tooltip-stat');
    const enchantEl = document.getElementById('tooltip-enchant');
    const durEl = document.getElementById('tooltip-durability');

    const rich = item as RichItemStack;
    const def = ITEM_DEFS[rich.id];
    const name = getItemName(rich.id);
    const enchanted = isStackEnchanted(rich);

    if (titleEl) {
      titleEl.textContent = name;
      if (enchanted) {
        titleEl.style.color = '#d977ff';
      } else if (rich.id === ItemId.DIAMOND || name.includes('Diamond') || name.includes('Lapis')) {
        titleEl.style.color = '#55ffff';
      } else if (rich.id === ItemId.GOLD_INGOT || name.includes('Gold')) {
        titleEl.style.color = '#ffff55';
      } else if (name.includes('Netherite')) {
        titleEl.style.color = '#c4a6b8';
      } else {
        titleEl.style.color = '#ffffff';
      }
    }

    if (statEl) {
      if (def?.toolType === 'sword') {
        const baseDmg = def.toolTier ? def.toolTier * 2 + 1 : 4;
        statEl.textContent = `+${baseDmg} Attack Damage`;
        statEl.style.display = 'block';
      } else if (def?.toolType === 'axe') {
        const axeDmg = def.toolTier ? def.toolTier * 2 : 3;
        statEl.textContent = `+${axeDmg} Attack Damage`;
        statEl.style.display = 'block';
      } else if (def?.armorSlot && def.defensePoints) {
        statEl.textContent = `+${def.defensePoints} Armor Defense`;
        statEl.style.display = 'block';
      } else if (def?.foodPoints) {
        statEl.textContent = `+${def.foodPoints} Hunger`;
        statEl.style.display = 'block';
      } else {
        statEl.style.display = 'none';
      }
    }

    if (enchantEl) {
      const lines: string[] = [];
      if (rich.enchantments && rich.enchantments.length > 0) {
        for (const ench of rich.enchantments) {
          lines.push(formatEnchantmentName(ench));
        }
      } else if (rich.enchantment) {
        lines.push(rich.enchantment);
      }

      if (lines.length > 0) {
        enchantEl.innerHTML = '';
        for (const line of lines) {
          const row = document.createElement('div');
          row.textContent = line;
          enchantEl.appendChild(row);
        }
        enchantEl.style.display = 'block';
      } else {
        enchantEl.style.display = 'none';
      }
    }

    if (durEl) {
      if (rich.durability !== undefined && rich.maxDurability !== undefined) {
        durEl.textContent = `Durability: ${rich.durability} / ${rich.maxDurability}`;
        durEl.style.display = 'block';
      } else {
        durEl.style.display = 'none';
      }
    }

    const left = Math.min(window.innerWidth - 230, e.clientX + 14);
    const top = Math.min(window.innerHeight - 110, e.clientY + 14);
    this.tooltipEl.style.left = `${Math.max(8, left)}px`;
    this.tooltipEl.style.top = `${Math.max(8, top)}px`;
    this.tooltipEl.classList.remove('hidden');
  }

  public hideTooltip(): void {
    if (this.touchTooltipTimer !== null) {
      clearTimeout(this.touchTooltipTimer);
      this.touchTooltipTimer = null;
    }
    if (!this.tooltipEl && typeof document !== 'undefined') {
      this.tooltipEl = document.getElementById('mc-tooltip');
    }
    this.tooltipEl?.classList.add('hidden');
  }

  public updateDraggedPreview(): void {
    if (!this.draggedItemEl && typeof document !== 'undefined') {
      this.draggedItemEl = document.getElementById('dragged-item');
    }
    if (!this.draggedItemEl) return;

    if (this.isContainerOpen && this.heldStack) {
      this.draggedItemEl.classList.remove('hidden');
      this.positionDraggedEl(this.lastMouseX, this.lastMouseY);
      this.renderSlotContent(this.draggedItemEl, this.heldStack, this.atlas);
    } else {
      this.draggedItemEl.classList.add('hidden');
      this.draggedItemEl.classList.remove('enchanted-glow');
      this.draggedItemEl.innerHTML = '';
    }
  }

  private positionDraggedEl(x: number, y: number): void {
    if (!this.draggedItemEl) return;
    const isTouchBody =
      document.body.classList.contains('has-touch') ||
      document.body.classList.contains('touch-device');
    if (isTouchBody) {
      if (x > 0 || y > 0) {
        const clampedX = Math.max(24, Math.min(window.innerWidth - 24, x));
        const clampedY = Math.max(24, Math.min(window.innerHeight - 24, y - 28));
        this.draggedItemEl.style.left = `${clampedX}px`;
        this.draggedItemEl.style.top = `${clampedY}px`;
      } else {
        this.draggedItemEl.style.left = `${Math.round(window.innerWidth * 0.5)}px`;
        this.draggedItemEl.style.top = `${Math.max(40, window.innerHeight - 54)}px`;
      }
      return;
    }

    if (x > 0 || y > 0) {
      this.draggedItemEl.style.left = `${x}px`;
      this.draggedItemEl.style.top = `${y}px`;
    } else {
      this.draggedItemEl.style.left = `${Math.round(window.innerWidth * 0.5)}px`;
      this.draggedItemEl.style.top = `${Math.max(40, window.innerHeight - 54)}px`;
    }
  }
}
