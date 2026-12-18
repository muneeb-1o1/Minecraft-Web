import { Block, ItemId, ITEM_DEFS, ItemEnchantment, EnchantmentType } from '../world/BlockTypes';

export interface ItemStack {
  id: number;
  count: number;
  durability?: number;
  maxDurability?: number;
  enchantments?: ItemEnchantment[];
}

export class Inventory {
  public static readonly HOTBAR_SIZE = 9;
  public static readonly MAIN_SIZE = 27;
  public static readonly TOTAL_SIZE = 36;

  // Slots 0-8: Hotbar, Slots 9-35: Main Inventory
  public slots: (ItemStack | null)[] = new Array(Inventory.TOTAL_SIZE).fill(null);
  // Armor Slots: 0: Helmet, 1: Chestplate, 2: Leggings, 3: Boots
  public armorSlots: (ItemStack | null)[] = new Array(4).fill(null);
  public selectedHotbarIndex: number = 0;

  // Callback when inventory state changes
  public onChange?: () => void;

  constructor() {
    this.initDefaultStartingItems();
  }

  private cloneStack(stack: ItemStack): ItemStack {
    const copy: ItemStack = { id: stack.id, count: stack.count };
    if (stack.durability !== undefined) copy.durability = stack.durability;
    if (stack.maxDurability !== undefined) copy.maxDurability = stack.maxDurability;
    if (stack.enchantments && stack.enchantments.length > 0) {
      copy.enchantments = stack.enchantments.map((e) => ({ type: e.type, level: e.level }));
    }
    return copy;
  }

  private isPlainStack(stack: ItemStack): boolean {
    const itemDef = ITEM_DEFS[stack.id];
    const hasCustomDurability =
      stack.durability !== undefined &&
      (itemDef?.maxDurability === undefined || stack.durability !== itemDef.maxDurability);
    const hasEnchantments = Boolean(stack.enchantments && stack.enchantments.length > 0);
    return !hasCustomDurability && !hasEnchantments;
  }

  // Starter survival items: wooden pickaxe, oak planks, torches, apple
  public initDefaultStartingItems() {
    const pickDef = ITEM_DEFS[ItemId.WOODEN_PICKAXE];
    this.slots[0] = {
      id: ItemId.WOODEN_PICKAXE,
      count: 1,
      durability: pickDef?.maxDurability || 59,
      maxDurability: pickDef?.maxDurability || 59
    };
    this.slots[1] = { id: Block.OAK_LOG, count: 16 };
    this.slots[2] = { id: Block.TORCH, count: 16 };
    this.slots[3] = { id: ItemId.APPLE, count: 8 };
    this.slots[4] = { id: Block.DIRT, count: 32 };
    this.onChange?.();
  }

  public clear() {
    this.slots.fill(null);
    this.armorSlots.fill(null);
    this.selectedHotbarIndex = 0;
    this.onChange?.();
  }

  public getSelectedSlot(): number {
    return this.selectedHotbarIndex;
  }

  public setSelectedSlot(index: number) {
    this.selectedHotbarIndex = ((index % Inventory.HOTBAR_SIZE) + Inventory.HOTBAR_SIZE) % Inventory.HOTBAR_SIZE;
    this.onChange?.();
  }

  public getSelectedItem(): ItemStack | null {
    return this.slots[this.selectedHotbarIndex];
  }

  public getSlot(index: number): ItemStack | null {
    if (index < 0 || index >= Inventory.TOTAL_SIZE) return null;
    return this.slots[index];
  }

  public setSlot(index: number, stack: ItemStack | null) {
    if (index < 0 || index >= Inventory.TOTAL_SIZE) return;
    this.slots[index] = stack ? this.cloneStack(stack) : null;
    this.onChange?.();
  }

  public getItemCount(id: number): number {
    let total = 0;
    for (let i = 0; i < Inventory.TOTAL_SIZE; i++) {
      const s = this.slots[i];
      if (s && s.id === id) {
        total += s.count;
      }
    }
    return total;
  }

  public getEnchantmentLevel(stack: ItemStack | null, type: EnchantmentType): number {
    if (!stack) return 0;
    if (stack.enchantments && stack.enchantments.length > 0) {
      let best = 0;
      for (const ench of stack.enchantments) {
        if (ench.type === type && ench.level > best) {
          best = ench.level;
        }
      }
      if (best > 0) return best;
    }

    // Backwards-compatible fallback for legacy string enchantment property
    const legacy = (stack as ItemStack & { enchantment?: string }).enchantment;
    if (typeof legacy === 'string' && legacy.length > 0) {
      const lower = legacy.toLowerCase();
      const normalizedType = type.replace('_', ' ');
      if (lower.startsWith(normalizedType)) {
        if (lower.endsWith(' iii')) return 3;
        if (lower.endsWith(' ii')) return 2;
        return 1;
      }
    }
    return 0;
  }

  public addItemStack(stack: ItemStack): boolean {
    return this.addItem(
      stack.id,
      stack.count,
      stack.durability,
      stack.maxDurability,
      stack.enchantments
    );
  }

  public canAddItem(
    id: number,
    count: number,
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[]
  ): boolean {
    if (count <= 0) return true;
    const itemDef = ITEM_DEFS[id];
    const maxStack = itemDef?.maxStack || 64;
    const isTool = maxStack === 1 || (itemDef && itemDef.maxDurability !== undefined);
    const hasEnchantments = Boolean(enchantments && enchantments.length > 0);
    const hasCustomDurability =
      durability !== undefined &&
      (itemDef?.maxDurability === undefined || durability !== itemDef.maxDurability);
    let capacity = 0;
    if (!isTool && !hasCustomDurability && !hasEnchantments) {
      for (const slot of this.slots) {
        if (slot && slot.id === id && slot.count < maxStack && this.isPlainStack(slot)) {
          capacity += maxStack - slot.count;
        }
      }
    }
    capacity += this.slots.filter((slot) => slot === null).length * maxStack;
    return capacity >= count;
  }

  // Add item stack to inventory
  public addItem(
    id: number,
    count: number,
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[]
  ): boolean {
    if (count <= 0) return true;

    const itemDef = ITEM_DEFS[id];
    const maxStack = itemDef?.maxStack || 64;
    const isTool = maxStack === 1 || (itemDef && itemDef.maxDurability !== undefined);
    const hasEnchantments = Boolean(enchantments && enchantments.length > 0);
    const hasCustomDurability =
      durability !== undefined &&
      (itemDef?.maxDurability === undefined || durability !== itemDef.maxDurability);

    if (!this.canAddItem(id, count, durability, maxDurability, enchantments)) return false;

    // 1. Only merge plain unenchanted, undamaged non-tool stacks with matching plain stacks
    if (!isTool && !hasCustomDurability && !hasEnchantments) {
      for (let i = 0; i < Inventory.TOTAL_SIZE; i++) {
        const slot = this.slots[i];
        if (slot && slot.id === id && slot.count < maxStack && this.isPlainStack(slot)) {
          const canAdd = Math.min(count, maxStack - slot.count);
          slot.count += canAdd;
          count -= canAdd;
          if (count <= 0) {
            this.onChange?.();
            return true;
          }
        }
      }
    }

    // 2. Try to put into empty slots
    for (let i = 0; i < Inventory.TOTAL_SIZE; i++) {
      if (!this.slots[i]) {
        const canAdd = Math.min(count, maxStack);
        const newStack: ItemStack = { id, count: canAdd };
        const toolMaxDur = maxDurability !== undefined ? maxDurability : itemDef?.maxDurability;
        if (toolMaxDur !== undefined) {
          newStack.durability = durability !== undefined ? durability : toolMaxDur;
          newStack.maxDurability = toolMaxDur;
        } else if (durability !== undefined) {
          newStack.durability = durability;
        }
        if (hasEnchantments && enchantments) {
          newStack.enchantments = enchantments.map((e) => ({ type: e.type, level: e.level }));
        }
        this.slots[i] = newStack;
        count -= canAdd;
        if (count <= 0) {
          this.onChange?.();
          return true;
        }
      }
    }

    this.onChange?.();
    return count <= 0;
  }

  // Damages the currently held item by amount. Returns true if the tool broke.
  public damageHeldItem(amount: number = 1): boolean {
    const slot = this.slots[this.selectedHotbarIndex];
    if (!slot || slot.durability === undefined) return false;

    const unbreakingLevel = this.getEnchantmentLevel(slot, 'unbreaking');
    let effectiveDamage = amount;
    if (unbreakingLevel > 0 && amount > 0) {
      effectiveDamage = 0;
      const chance = 1 / (unbreakingLevel + 1);
      for (let i = 0; i < amount; i++) {
        if (Math.random() < chance) {
          effectiveDamage++;
        }
      }
      if (effectiveDamage === 0) {
        return false;
      }
    }

    slot.durability -= effectiveDamage;
    if (slot.durability <= 0) {
      this.slots[this.selectedHotbarIndex] = null;
      this.onChange?.();
      return true; // Broke!
    }

    this.onChange?.();
    return false;
  }

  // Remove count of item from a specific slot
  public removeFromSlot(index: number, count: number = 1): boolean {
    const slot = this.slots[index];
    if (!slot || slot.count < count) return false;

    slot.count -= count;
    if (slot.count <= 0) {
      this.slots[index] = null;
    }
    this.onChange?.();
    return true;
  }

  // Calculate cumulative defense points (0 - 20) from equipped armor
  public getArmorDefense(): number {
    let total = 0;
    for (const stack of this.armorSlots) {
      if (stack) {
        const def = ITEM_DEFS[stack.id]?.defensePoints || 0;
        total += def;
      }
    }
    return Math.min(20, total);
  }

  // Get specific armor slot (0: Helmet, 1: Chestplate, 2: Leggings, 3: Boots)
  public getArmorSlot(index: number): ItemStack | null {
    if (index < 0 || index >= 4) return null;
    return this.armorSlots[index];
  }

  // Set armor slot directly
  public setArmorSlot(index: number, stack: ItemStack | null) {
    if (index < 0 || index >= 4) return;
    this.armorSlots[index] = stack ? this.cloneStack(stack) : null;
    this.onChange?.();
  }

  // Equip armor piece into appropriate slot, returning previously worn item (if any)
  public equipArmor(stack: ItemStack): ItemStack | null {
    const itemDef = ITEM_DEFS[stack.id];
    if (!itemDef?.armorSlot) return stack;

    let slotIdx = 0;
    if (itemDef.armorSlot === 'chestplate') slotIdx = 1;
    else if (itemDef.armorSlot === 'leggings') slotIdx = 2;
    else if (itemDef.armorSlot === 'boots') slotIdx = 3;

    const previous = this.armorSlots[slotIdx];
    this.armorSlots[slotIdx] = { ...this.cloneStack(stack), count: 1 };
    this.onChange?.();
    return previous;
  }

  // Damage all equipped armor pieces
  public damageArmor(amount: number = 1) {
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const piece = this.armorSlots[i];
      if (piece && piece.durability !== undefined) {
        piece.durability -= amount;
        changed = true;
        if (piece.durability <= 0) {
          this.armorSlots[i] = null;
        }
      }
    }
    if (changed) this.onChange?.();
  }

  // Swap or combine two slots
  public handleSlotClick(fromSlot: number, toSlot: number): boolean {
    const from = this.slots[fromSlot];
    const to = this.slots[toSlot];

    if (!from) return false;

    const maxStack = ITEM_DEFS[from.id]?.maxStack || 64;

    // Combine same items only when both stacks are plain and not tools
    if (to && to.id === from.id && to.count < maxStack && this.isPlainStack(from) && this.isPlainStack(to)) {
      const transfer = Math.min(from.count, maxStack - to.count);
      to.count += transfer;
      from.count -= transfer;
      if (from.count <= 0) {
        this.slots[fromSlot] = null;
      }
      this.onChange?.();
      return true;
    }

    // Swap slots
    this.slots[toSlot] = from;
    this.slots[fromSlot] = to;
    this.onChange?.();
    return true;
  }

  // Count total amount of an item ID in inventory
  public countItem(id: number): number {
    let total = 0;
    for (let i = 0; i < Inventory.TOTAL_SIZE; i++) {
      const slot = this.slots[i];
      if (slot && slot.id === id) {
        total += slot.count;
      }
    }
    return total;
  }

  // Remove total count of an item ID across slots
  public removeItem(id: number, count: number): boolean {
    if (this.countItem(id) < count) return false;
    let remaining = count;
    for (let i = 0; i < Inventory.TOTAL_SIZE && remaining > 0; i++) {
      const slot = this.slots[i];
      if (slot && slot.id === id) {
        const take = Math.min(slot.count, remaining);
        slot.count -= take;
        remaining -= take;
        if (slot.count <= 0) {
          this.slots[i] = null;
        }
      }
    }
    this.onChange?.();
    return true;
  }

  private normalizeDeserializedStack(raw: any): ItemStack | null {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'number' || typeof raw.count !== 'number') {
      return null;
    }
    const stack: ItemStack = { id: raw.id, count: raw.count };
    if (typeof raw.durability === 'number') stack.durability = raw.durability;
    if (typeof raw.maxDurability === 'number') stack.maxDurability = raw.maxDurability;
    if (Array.isArray(raw.enchantments)) {
      stack.enchantments = raw.enchantments
        .filter((e: any) => e && typeof e.type === 'string' && typeof e.level === 'number')
        .map((e: any) => ({ type: e.type as EnchantmentType, level: e.level }));
    }
    return stack;
  }

  public serialize(): string {
    return JSON.stringify({
      slots: this.slots,
      armor: this.armorSlots,
      selectedHotbarIndex: this.selectedHotbarIndex
    });
  }

  public deserialize(json: string) {
    try {
      const parsed = JSON.parse(json);
      if (Array.isArray(parsed) && parsed.length === Inventory.TOTAL_SIZE) {
        this.slots = parsed.map((s) => this.normalizeDeserializedStack(s));
        this.onChange?.();
      } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.slots)) {
          this.slots = new Array(Inventory.TOTAL_SIZE)
            .fill(null)
            .map((_, idx) => this.normalizeDeserializedStack(parsed.slots[idx]));
        }
        if (Array.isArray(parsed.armor) && parsed.armor.length === 4) {
          this.armorSlots = parsed.armor.map((s: any) => this.normalizeDeserializedStack(s));
        }
        if (typeof parsed.selectedHotbarIndex === 'number') {
          this.selectedHotbarIndex =
            ((parsed.selectedHotbarIndex % Inventory.HOTBAR_SIZE) + Inventory.HOTBAR_SIZE) %
            Inventory.HOTBAR_SIZE;
        }
        this.onChange?.();
      }
    } catch {
      // ignore
    }
  }
}
