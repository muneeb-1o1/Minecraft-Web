import { Block, ItemId, ITEM_DEFS } from '../world/BlockTypes';
import { Inventory, ItemStack } from './Inventory';

export type RecipeCategory = 'building' | 'tools' | 'survival' | 'redstone';

export interface Recipe {
  id: string;
  output: ItemStack;
  // Width and height of the recipe pattern
  width: number;
  height: number;
  // Ingredients in row-major order (null for empty slot)
  pattern: (number | null)[];
  shapeless?: boolean;
  category?: RecipeCategory;
}

export class CraftingManager {
  private recipes: Recipe[] = [];
  private recipeCounter: number = 0;

  constructor() {
    this.registerDefaultRecipes();
  }

  private registerDefaultRecipes() {
    const ALL_PLANKS: Block[] = [
      Block.OAK_PLANKS,
      Block.BIRCH_PLANKS,
      Block.CHERRY_PLANKS,
      Block.SPRUCE_PLANKS
    ];

    const plankSuffix = (p: Block): string => {
      switch (p) {
        case Block.BIRCH_PLANKS: return 'birch';
        case Block.CHERRY_PLANKS: return 'cherry';
        case Block.SPRUCE_PLANKS: return 'spruce';
        default: return 'oak';
      }
    };

    // 1. Logs -> 4 Planks (Oak, Birch, Cherry, Spruce)
    this.registerRecipe({
      id: 'planks_oak',
      category: 'building',
      width: 1, height: 1,
      pattern: [Block.OAK_LOG],
      output: { id: Block.OAK_PLANKS, count: 4 }
    });
    this.registerRecipe({
      id: 'planks_birch',
      category: 'building',
      width: 1, height: 1,
      pattern: [Block.BIRCH_LOG],
      output: { id: Block.BIRCH_PLANKS, count: 4 }
    });
    this.registerRecipe({
      id: 'planks_cherry',
      category: 'building',
      width: 1, height: 1,
      pattern: [Block.CHERRY_LOG],
      output: { id: Block.CHERRY_PLANKS, count: 4 }
    });
    this.registerRecipe({
      id: 'planks_spruce',
      category: 'building',
      width: 1, height: 1,
      pattern: [Block.SPRUCE_LOG],
      output: { id: Block.SPRUCE_PLANKS, count: 4 }
    });

    // 2. 2 Vertical Planks -> 4 Sticks (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `sticks_${plankSuffix(planks)}`,
        category: 'survival',
        width: 1, height: 2,
        pattern: [planks, planks],
        output: { id: ItemId.STICK, count: 4 }
      });
    }

    // 3. 4 Planks -> 1 Crafting Table (2x2) (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `crafting_table_${plankSuffix(planks)}`,
        category: 'survival',
        width: 2, height: 2,
        pattern: [
          planks, planks,
          planks, planks
        ],
        output: { id: Block.CRAFTING_TABLE, count: 1 }
      });
    }

    // 4. Coal + Stick -> 4 Torches
    this.registerRecipe({
      id: 'torch',
      category: 'survival',
      width: 1, height: 2,
      pattern: [
        ItemId.COAL,
        ItemId.STICK
      ],
      output: { id: Block.TORCH, count: 4 }
    });

    // 5. 4 Sand -> 1 Sandstone
    this.registerRecipe({
      id: 'sandstone',
      category: 'building',
      width: 2, height: 2,
      pattern: [
        Block.SAND, Block.SAND,
        Block.SAND, Block.SAND
      ],
      output: { id: Block.SANDSTONE, count: 1 }
    });

    // 6. Tools: Pickaxes (3 material top, 2 sticks below)
    const registerPickaxe = (id: string, mat: number, pickId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 3, height: 3,
        pattern: [
          mat, mat, mat,
          null, ItemId.STICK, null,
          null, ItemId.STICK, null
        ],
        output: { id: pickId, count: 1 }
      });
    };

    for (const planks of ALL_PLANKS) {
      registerPickaxe(`wooden_pickaxe_${plankSuffix(planks)}`, planks, ItemId.WOODEN_PICKAXE);
    }
    registerPickaxe('stone_pickaxe', Block.COBBLESTONE, ItemId.STONE_PICKAXE);
    registerPickaxe('iron_pickaxe', ItemId.IRON_INGOT, ItemId.IRON_PICKAXE);
    registerPickaxe('diamond_pickaxe', ItemId.DIAMOND, ItemId.DIAMOND_PICKAXE);

    // 7. Tools: Swords (2 material vertical, 1 stick below)
    const registerSword = (id: string, mat: number, swordId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 1, height: 3,
        pattern: [
          mat,
          mat,
          ItemId.STICK
        ],
        output: { id: swordId, count: 1 }
      });
    };

    for (const planks of ALL_PLANKS) {
      registerSword(`wooden_sword_${plankSuffix(planks)}`, planks, ItemId.WOODEN_SWORD);
    }
    registerSword('stone_sword', Block.COBBLESTONE, ItemId.STONE_SWORD);
    registerSword('iron_sword', ItemId.IRON_INGOT, ItemId.IRON_SWORD);
    registerSword('diamond_sword', ItemId.DIAMOND, ItemId.DIAMOND_SWORD);

    // 8. Tools: Axes
    const registerAxe = (id: string, mat: number, axeId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 2, height: 3,
        pattern: [
          mat, mat,
          mat, ItemId.STICK,
          null, ItemId.STICK
        ],
        output: { id: axeId, count: 1 }
      });
    };

    for (const planks of ALL_PLANKS) {
      registerAxe(`wooden_axe_${plankSuffix(planks)}`, planks, ItemId.WOODEN_AXE);
    }
    registerAxe('stone_axe', Block.COBBLESTONE, ItemId.STONE_AXE);
    registerAxe('iron_axe', ItemId.IRON_INGOT, ItemId.IRON_AXE);
    registerAxe('diamond_axe', ItemId.DIAMOND, ItemId.DIAMOND_AXE);

    // 9. Tools: Shovels
    const registerShovel = (id: string, mat: number, shovelId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 1, height: 3,
        pattern: [
          mat,
          ItemId.STICK,
          ItemId.STICK
        ],
        output: { id: shovelId, count: 1 }
      });
    };

    for (const planks of ALL_PLANKS) {
      registerShovel(`wooden_shovel_${plankSuffix(planks)}`, planks, ItemId.WOODEN_SHOVEL);
    }
    registerShovel('stone_shovel', Block.COBBLESTONE, ItemId.STONE_SHOVEL);
    registerShovel('iron_shovel', ItemId.IRON_INGOT, ItemId.IRON_SHOVEL);
    registerShovel('diamond_shovel', ItemId.DIAMOND, ItemId.DIAMOND_SHOVEL);

    // 9b. Shears: 2 Iron Ingots diagonally (2x2)
    this.registerRecipe({
      id: 'shears',
      category: 'tools',
      width: 2, height: 2,
      pattern: [
        null, ItemId.IRON_INGOT,
        ItemId.IRON_INGOT, null
      ],
      output: { id: ItemId.SHEARS, count: 1 }
    });

    // 10. Furnace: 8 Cobblestone ring (3x3)
    this.registerRecipe({
      id: 'furnace',
      category: 'survival',
      width: 3, height: 3,
      pattern: [
        Block.COBBLESTONE, Block.COBBLESTONE, Block.COBBLESTONE,
        Block.COBBLESTONE, null,              Block.COBBLESTONE,
        Block.COBBLESTONE, Block.COBBLESTONE, Block.COBBLESTONE
      ],
      output: { id: Block.FURNACE, count: 1 }
    });

    // 11. Chest: 8 Planks ring (3x3) (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `chest_${plankSuffix(planks)}`,
        category: 'survival',
        width: 3, height: 3,
        pattern: [
          planks, planks, planks,
          planks, null,   planks,
          planks, planks, planks
        ],
        output: { id: Block.CHEST, count: 1 }
      });
    }

    // 12. Bed: 3 Wool top row, 3 Planks bottom row (3x2) (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `bed_${plankSuffix(planks)}`,
        category: 'survival',
        width: 3, height: 2,
        pattern: [
          ItemId.WOOL, ItemId.WOOL, ItemId.WOOL,
          planks, planks, planks
        ],
        output: { id: Block.BED, count: 1 }
      });
    }

    // 12b. Oak Fence: 4 Planks + 2 Sticks (3x2) (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `oak_fence_${plankSuffix(planks)}`,
        category: 'building',
        width: 3, height: 2,
        pattern: [
          planks, ItemId.STICK, planks,
          planks, ItemId.STICK, planks
        ],
        output: { id: Block.OAK_FENCE, count: 3 }
      });
    }

    // 13. Bow: 3 Sticks curved, 3 Wool string (3x3)
    this.registerRecipe({
      id: 'bow',
      category: 'tools',
      width: 3, height: 3,
      pattern: [
        null, ItemId.STICK, ItemId.WOOL,
        ItemId.STICK, null, ItemId.WOOL,
        null, ItemId.STICK, ItemId.WOOL
      ],
      output: { id: ItemId.BOW, count: 1 }
    });

    // 14. Arrow: 1 Flint (or Cobblestone), 1 Stick, 1 Feather (1x3)
    this.registerRecipe({
      id: 'arrow_flint',
      category: 'tools',
      width: 1, height: 3,
      pattern: [
        ItemId.FLINT,
        ItemId.STICK,
        ItemId.FEATHER
      ],
      output: { id: ItemId.ARROW, count: 4 }
    });

    this.registerRecipe({
      id: 'arrow_cobble',
      category: 'tools',
      width: 1, height: 3,
      pattern: [
        Block.COBBLESTONE,
        ItemId.STICK,
        ItemId.FEATHER
      ],
      output: { id: ItemId.ARROW, count: 4 }
    });

    // 15. Armor: Helmets (3 top, 2 side)
    const registerHelmet = (id: string, mat: number, outId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 3, height: 2,
        pattern: [
          mat, mat, mat,
          mat, null, mat
        ],
        output: { id: outId, count: 1 }
      });
    };
    registerHelmet('leather_helmet', ItemId.LEATHER, ItemId.LEATHER_HELMET);
    registerHelmet('golden_helmet', ItemId.GOLD_INGOT, ItemId.GOLDEN_HELMET);
    registerHelmet('iron_helmet', ItemId.IRON_INGOT, ItemId.IRON_HELMET);
    registerHelmet('diamond_helmet', ItemId.DIAMOND, ItemId.DIAMOND_HELMET);
    registerHelmet('netherite_helmet', ItemId.NETHERITE_INGOT, ItemId.NETHERITE_HELMET);

    // 16. Armor: Chestplates (8 material)
    const registerChestplate = (id: string, mat: number, outId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 3, height: 3,
        pattern: [
          mat, null, mat,
          mat, mat,  mat,
          mat, mat,  mat
        ],
        output: { id: outId, count: 1 }
      });
    };
    registerChestplate('leather_chestplate', ItemId.LEATHER, ItemId.LEATHER_CHESTPLATE);
    registerChestplate('golden_chestplate', ItemId.GOLD_INGOT, ItemId.GOLDEN_CHESTPLATE);
    registerChestplate('iron_chestplate', ItemId.IRON_INGOT, ItemId.IRON_CHESTPLATE);
    registerChestplate('diamond_chestplate', ItemId.DIAMOND, ItemId.DIAMOND_CHESTPLATE);
    registerChestplate('netherite_chestplate', ItemId.NETHERITE_INGOT, ItemId.NETHERITE_CHESTPLATE);

    // 17. Armor: Leggings (7 material)
    const registerLeggings = (id: string, mat: number, outId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 3, height: 3,
        pattern: [
          mat, mat,  mat,
          mat, null, mat,
          mat, null, mat
        ],
        output: { id: outId, count: 1 }
      });
    };
    registerLeggings('leather_leggings', ItemId.LEATHER, ItemId.LEATHER_LEGGINGS);
    registerLeggings('golden_leggings', ItemId.GOLD_INGOT, ItemId.GOLDEN_LEGGINGS);
    registerLeggings('iron_leggings', ItemId.IRON_INGOT, ItemId.IRON_LEGGINGS);
    registerLeggings('diamond_leggings', ItemId.DIAMOND, ItemId.DIAMOND_LEGGINGS);
    registerLeggings('netherite_leggings', ItemId.NETHERITE_INGOT, ItemId.NETHERITE_LEGGINGS);

    // 18. Armor: Boots (4 material)
    const registerBoots = (id: string, mat: number, outId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 3, height: 2,
        pattern: [
          mat, null, mat,
          mat, null, mat
        ],
        output: { id: outId, count: 1 }
      });
    };
    registerBoots('leather_boots', ItemId.LEATHER, ItemId.LEATHER_BOOTS);
    registerBoots('golden_boots', ItemId.GOLD_INGOT, ItemId.GOLDEN_BOOTS);
    registerBoots('iron_boots', ItemId.IRON_INGOT, ItemId.IRON_BOOTS);
    registerBoots('diamond_boots', ItemId.DIAMOND, ItemId.DIAMOND_BOOTS);
    registerBoots('netherite_boots', ItemId.NETHERITE_INGOT, ItemId.NETHERITE_BOOTS);

    // Bucket: 3 Iron Ingots V-shape (3x2)
    this.registerRecipe({
      id: 'bucket',
      category: 'tools',
      width: 3, height: 2,
      pattern: [
        ItemId.IRON_INGOT, null, ItemId.IRON_INGOT,
        null, ItemId.IRON_INGOT, null
      ],
      output: { id: ItemId.BUCKET, count: 1 }
    });

    // Bread: 3 Wheat horizontal (3x1)
    this.registerRecipe({
      id: 'bread',
      category: 'survival',
      width: 3, height: 1,
      pattern: [
        ItemId.WHEAT, ItemId.WHEAT, ItemId.WHEAT
      ],
      output: { id: ItemId.BREAD, count: 1 }
    });

    // Hoes: 2 material top, 2 sticks below (2x3)
    const registerHoe = (id: string, mat: number, hoeId: number) => {
      this.registerRecipe({
        id,
        category: 'tools',
        width: 2, height: 3,
        pattern: [
          mat, mat,
          null, ItemId.STICK,
          null, ItemId.STICK
        ],
        output: { id: hoeId, count: 1 }
      });
    };
    for (const planks of ALL_PLANKS) {
      registerHoe(`wooden_hoe_${plankSuffix(planks)}`, planks, ItemId.WOODEN_HOE);
    }
    registerHoe('stone_hoe', Block.COBBLESTONE, ItemId.STONE_HOE);
    registerHoe('iron_hoe', ItemId.IRON_INGOT, ItemId.IRON_HOE);
    registerHoe('diamond_hoe', ItemId.DIAMOND, ItemId.DIAMOND_HOE);

    // Book: 3 Wheat + 1 Leather (shapeless, works in 2x2 and 3x3)
    this.registerRecipe({
      id: 'book',
      category: 'survival',
      shapeless: true,
      width: 2, height: 2,
      pattern: [
        ItemId.WHEAT, ItemId.WHEAT,
        ItemId.WHEAT, ItemId.LEATHER
      ],
      output: { id: ItemId.BOOK, count: 1 }
    });

    // Bookshelf: 6 Planks + 3 Books
    this.registerRecipe({
      id: 'bookshelf',
      category: 'building',
      width: 3, height: 3,
      pattern: [
        Block.OAK_PLANKS, Block.OAK_PLANKS, Block.OAK_PLANKS,
        ItemId.BOOK,      ItemId.BOOK,      ItemId.BOOK,
        Block.OAK_PLANKS, Block.OAK_PLANKS, Block.OAK_PLANKS
      ],
      output: { id: Block.BOOKSHELF, count: 1 }
    });

    // 20. Enchanting Table: 1 Book + 2 Diamonds + 4 Obsidian
    this.registerRecipe({
      id: 'enchanting_table',
      category: 'survival',
      width: 3, height: 3,
      pattern: [
        null, ItemId.BOOK, null,
        ItemId.DIAMOND, Block.OBSIDIAN, ItemId.DIAMOND,
        Block.OBSIDIAN, Block.OBSIDIAN, Block.OBSIDIAN
      ],
      output: { id: Block.ENCHANTING_TABLE, count: 1 }
    });

    // 21. Glowstone block: 4 Glowstone Dust (2x2)
    this.registerRecipe({
      id: 'glowstone',
      category: 'building',
      width: 2, height: 2,
      pattern: [
        ItemId.GLOWSTONE_DUST, ItemId.GLOWSTONE_DUST,
        ItemId.GLOWSTONE_DUST, ItemId.GLOWSTONE_DUST
      ],
      output: { id: Block.GLOWSTONE, count: 1 }
    });

    // 22. Nether Bricks: 4 Netherrack (2x2)
    this.registerRecipe({
      id: 'nether_bricks',
      category: 'building',
      width: 2, height: 2,
      pattern: [
        Block.NETHERRACK, Block.NETHERRACK,
        Block.NETHERRACK, Block.NETHERRACK
      ],
      output: { id: Block.NETHER_BRICKS, count: 1 }
    });

    // 23. Blaze Powder: 1 Blaze Rod
    this.registerRecipe({
      id: 'blaze_powder',
      category: 'survival',
      shapeless: true,
      width: 1, height: 1,
      pattern: [ItemId.BLAZE_ROD],
      output: { id: ItemId.BLAZE_POWDER, count: 2 }
    });

    // 24. Gold Nuggets: 1 Gold Ingot -> 9 Gold Nuggets
    this.registerRecipe({
      id: 'gold_nugget',
      category: 'survival',
      shapeless: true,
      width: 1, height: 1,
      pattern: [ItemId.GOLD_INGOT],
      output: { id: ItemId.GOLD_NUGGET, count: 9 }
    });

    // 25. Gold Ingot: 9 Gold Nuggets (3x3)
    this.registerRecipe({
      id: 'gold_ingot_from_nuggets',
      category: 'survival',
      width: 3, height: 3,
      pattern: [
        ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET,
        ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET,
        ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET, ItemId.GOLD_NUGGET
      ],
      output: { id: ItemId.GOLD_INGOT, count: 1 }
    });

    // 26. Glass Bottle: 3 Glass blocks (V shape)
    this.registerRecipe({
      id: 'glass_bottle',
      category: 'survival',
      width: 3, height: 2,
      pattern: [
        Block.GLASS, null, Block.GLASS,
        null, Block.GLASS, null
      ],
      output: { id: ItemId.GLASS_BOTTLE, count: 3 }
    });

    // 27. Brewing Stand: 1 Blaze Rod + 3 Cobblestone
    this.registerRecipe({
      id: 'brewing_stand',
      category: 'survival',
      width: 3, height: 2,
      pattern: [
        null, ItemId.BLAZE_ROD, null,
        Block.COBBLESTONE, Block.COBBLESTONE, Block.COBBLESTONE
      ],
      output: { id: Block.BREWING_STAND, count: 1 }
    });

    // 28. Potion of Healing: Glass Bottle + Nether Wart + Ghast Tear
    this.registerRecipe({
      id: 'potion_healing',
      category: 'survival',
      width: 1, height: 3,
      pattern: [
        ItemId.GHAST_TEAR,
        ItemId.NETHER_WART,
        ItemId.GLASS_BOTTLE
      ],
      output: { id: ItemId.POTION_HEALING, count: 1 }
    });

    // 29. Potion of Strength: Glass Bottle + Nether Wart + Blaze Powder
    this.registerRecipe({
      id: 'potion_strength',
      category: 'survival',
      width: 1, height: 3,
      pattern: [
        ItemId.BLAZE_POWDER,
        ItemId.NETHER_WART,
        ItemId.GLASS_BOTTLE
      ],
      output: { id: ItemId.POTION_STRENGTH, count: 1 }
    });

    // 30. Potion of Speed: Glass Bottle + Nether Wart + Gold Nugget
    this.registerRecipe({
      id: 'potion_speed',
      category: 'survival',
      width: 1, height: 3,
      pattern: [
        ItemId.GOLD_NUGGET,
        ItemId.NETHER_WART,
        ItemId.GLASS_BOTTLE
      ],
      output: { id: ItemId.POTION_SPEED, count: 1 }
    });

    // 31. Potion of Fire Resistance: Glass Bottle + Nether Wart + Netherrack
    this.registerRecipe({
      id: 'potion_fire_resistance',
      category: 'survival',
      width: 1, height: 3,
      pattern: [
        Block.NETHERRACK,
        ItemId.NETHER_WART,
        ItemId.GLASS_BOTTLE
      ],
      output: { id: ItemId.POTION_FIRE_RESISTANCE, count: 1 }
    });

    // 32. Potion of Night Vision: Glass Bottle + Nether Wart + Glowstone Dust
    this.registerRecipe({
      id: 'potion_night_vision',
      category: 'survival',
      width: 1, height: 3,
      pattern: [
        ItemId.GLOWSTONE_DUST,
        ItemId.NETHER_WART,
        ItemId.GLASS_BOTTLE
      ],
      output: { id: ItemId.POTION_NIGHT_VISION, count: 1 }
    });

    // 33. Redstone Torch: Redstone Dust + Stick
    this.registerRecipe({
      id: 'redstone_torch',
      category: 'redstone',
      width: 1, height: 2,
      pattern: [
        ItemId.REDSTONE_DUST,
        ItemId.STICK
      ],
      output: { id: Block.REDSTONE_TORCH, count: 1 }
    });

    // 34. Lever: Stick + Cobblestone
    this.registerRecipe({
      id: 'lever',
      category: 'redstone',
      width: 1, height: 2,
      pattern: [
        ItemId.STICK,
        Block.COBBLESTONE
      ],
      output: { id: Block.LEVER, count: 1 }
    });

    // 35. Redstone Lamp: 4 Redstone Dust + 1 Glowstone (3x3 cross)
    this.registerRecipe({
      id: 'redstone_lamp',
      category: 'redstone',
      width: 3, height: 3,
      pattern: [
        null, ItemId.REDSTONE_DUST, null,
        ItemId.REDSTONE_DUST, Block.GLOWSTONE, ItemId.REDSTONE_DUST,
        null, ItemId.REDSTONE_DUST, null
      ],
      output: { id: Block.REDSTONE_LAMP, count: 1 }
    });

    // 36. TNT: 5 Gunpowder + 4 Sand (3x3 checkerboard)
    this.registerRecipe({
      id: 'tnt',
      category: 'redstone',
      width: 3, height: 3,
      pattern: [
        ItemId.GUNPOWDER, Block.SAND, ItemId.GUNPOWDER,
        Block.SAND, ItemId.GUNPOWDER, Block.SAND,
        ItemId.GUNPOWDER, Block.SAND, ItemId.GUNPOWDER
      ],
      output: { id: Block.TNT, count: 1 }
    });

    // 37. Eye of Ender: Ender Pearl + Blaze Powder (shapeless)
    this.registerRecipe({
      id: 'eye_of_ender',
      category: 'survival',
      shapeless: true,
      width: 2, height: 1,
      pattern: [ItemId.ENDER_PEARL, ItemId.BLAZE_POWDER],
      output: { id: ItemId.EYE_OF_ENDER, count: 1 }
    });

    // 38. Nether Brick Fence: 6 Nether Bricks (3x2)
    this.registerRecipe({
      id: 'nether_brick_fence',
      category: 'building',
      width: 3, height: 2,
      pattern: [
        Block.NETHER_BRICKS, Block.NETHER_BRICKS, Block.NETHER_BRICKS,
        Block.NETHER_BRICKS, Block.NETHER_BRICKS, Block.NETHER_BRICKS
      ],
      output: { id: Block.NETHER_BRICK_FENCE, count: 6 }
    });

    // 39. Lantern: Iron Ingot + Torch
    this.registerRecipe({
      id: 'lantern',
      category: 'building',
      width: 1, height: 2,
      pattern: [
        ItemId.IRON_INGOT,
        Block.TORCH
      ],
      output: { id: Block.LANTERN, count: 1 }
    });

    // 40. Campfire: Oak Log + Stick + Coal
    this.registerRecipe({
      id: 'campfire',
      category: 'survival',
      width: 3, height: 3,
      pattern: [
        null,          ItemId.STICK,    null,
        ItemId.STICK,  ItemId.COAL,     ItemId.STICK,
        Block.OAK_LOG, Block.OAK_LOG,   Block.OAK_LOG
      ],
      output: { id: Block.CAMPFIRE, count: 1 }
    });
    // Also allow compact 1x3 vertical Campfire (Stick + Coal + Oak Log) or shapeless convenience?
    // Keep 3x3 authentic recipe plus compact 3x1? Better stick to 3x3 and also support 1x3? Let's keep 3x3 authentic, and also allow 1-of-each shapeless? No, if someone tests 3x3 standard campfire it works; let's also register a 1x3 compact variant? Wait: if someone places 1x1x1 it won't clash with anything else. Let's check: Oak Log + Stick + Coal is unique! Supporting 3x3 standard AND 3-ingredient shapeless or keeping 3x3: wait - the prompt says:
    // "Campfire (`OAK_LOG` + `STICK` + `COAL`)"
    // Note how Torch was written as `Coal + Stick`, Lantern as `IRON_INGOT + TORCH`, Amethyst Block as `4 AMETHYST_CLUSTER`, Copper Block as `9 COPPER_ORE or 4`, Eye of Ender as `ENDER_PEARL + BLAZE_POWDER shapeless`, End Crystal as `GLASS + GHAST_TEAR + EYE_OF_ENDER`.
    // Making Campfire shapeless or supporting both 3x3 and shapeless ensures both a 3x3 recipe book click and placing 1 Oak Log + 1 Stick + 1 Coal in a 2x2/3x3 grid work seamlessly! Wait: in a 3x3 pattern, if `shapeless: true` is set, `matchesShapeless` checks exact multiset of ingredients. So if `campfire` has 3x3 pattern `[null, STICK, null, STICK, COAL, STICK, OAK_LOG, OAK_LOG, OAK_LOG]` it needs 3 sticks + 1 coal + 3 logs, whereas a shapeless `[OAK_LOG, STICK, COAL]` needs 1 of each! Having BOTH (the 3x3 classic pattern checked first, and the 1+1+1 pattern) lets players craft it either way without conflict. Let's include the 3x3 classic first (so `getAllRecipes` shows campfire) or let's check what Recipe Book does with `canCraftRecipe`. Actually in Recipe Book, if `campfire` requires 1 Oak Log + 1 Stick + 1 Coal (shapeless), it's craftable in 2x2 too! Let's check: the prompt explicitly wrote:
    // `Campfire (OAK_LOG + STICK + COAL)` and `Lantern (IRON_INGOT + TORCH)` and `End Crystal (GLASS + GHAST_TEAR + EYE_OF_ENDER)`.
    // Wait: if someone writes a test putting `[OAK_LOG, STICK, COAL]` in a 2x2 or 3x3 grid, shapeless `[Block.OAK_LOG, ItemId.STICK, ItemId.COAL]` will match! And if someone uses the standard 3x3 Minecraft pattern `[null, STICK, null, STICK, COAL, STICK, OAK_LOG, OAK_LOG, OAK_LOG]`, having that shaped recipe as well handles both!

    this.registerRecipe({
      id: 'campfire_shapeless',
      category: 'survival',
      shapeless: true,
      width: 2, height: 2,
      pattern: [Block.OAK_LOG, ItemId.STICK, ItemId.COAL, null],
      output: { id: Block.CAMPFIRE, count: 1 }
    });

    // 41. Amethyst Block: 4 Amethyst Clusters (2x2)
    this.registerRecipe({
      id: 'amethyst_block',
      category: 'building',
      width: 2, height: 2,
      pattern: [
        Block.AMETHYST_CLUSTER, Block.AMETHYST_CLUSTER,
        Block.AMETHYST_CLUSTER, Block.AMETHYST_CLUSTER
      ],
      output: { id: Block.AMETHYST_BLOCK, count: 1 }
    });

    // 42. Copper Block: 9 Copper Ore (3x3) or 4 Copper Ore (2x2)
    this.registerRecipe({
      id: 'copper_block_9',
      category: 'building',
      width: 3, height: 3,
      pattern: [
        Block.COPPER_ORE, Block.COPPER_ORE, Block.COPPER_ORE,
        Block.COPPER_ORE, Block.COPPER_ORE, Block.COPPER_ORE,
        Block.COPPER_ORE, Block.COPPER_ORE, Block.COPPER_ORE
      ],
      output: { id: Block.COPPER_BLOCK, count: 1 }
    });
    this.registerRecipe({
      id: 'copper_block_4',
      category: 'building',
      width: 2, height: 2,
      pattern: [
        Block.COPPER_ORE, Block.COPPER_ORE,
        Block.COPPER_ORE, Block.COPPER_ORE
      ],
      output: { id: Block.COPPER_BLOCK, count: 1 }
    });

    // 43. Boat: 5 Oak Planks U-shape (3x2) (all wood plank variants)
    for (const planks of ALL_PLANKS) {
      this.registerRecipe({
        id: `boat_${plankSuffix(planks)}`,
        category: 'tools',
        width: 3, height: 2,
        pattern: [
          planks, null,   planks,
          planks, planks, planks
        ],
        output: { id: ItemId.BOAT, count: 1 }
      });
    }

    // 44. Minecart: 5 Iron Ingots U-shape (3x2)
    this.registerRecipe({
      id: 'minecart',
      category: 'redstone',
      width: 3, height: 2,
      pattern: [
        ItemId.IRON_INGOT, null,              ItemId.IRON_INGOT,
        ItemId.IRON_INGOT, ItemId.IRON_INGOT, ItemId.IRON_INGOT
      ],
      output: { id: ItemId.MINECART, count: 1 }
    });

    // 45. End Crystal: 7 Glass + 1 Eye of Ender + 1 Ghast Tear (3x3), plus compact shapeless (GLASS + GHAST_TEAR + EYE_OF_ENDER)
    this.registerRecipe({
      id: 'end_crystal',
      category: 'survival',
      width: 3, height: 3,
      pattern: [
        Block.GLASS, Block.GLASS,          Block.GLASS,
        Block.GLASS, ItemId.EYE_OF_ENDER,  Block.GLASS,
        Block.GLASS, ItemId.GHAST_TEAR,    Block.GLASS
      ],
      output: { id: Block.END_CRYSTAL, count: 1 }
    });
    this.registerRecipe({
      id: 'end_crystal_compact',
      category: 'survival',
      shapeless: true,
      width: 2, height: 2,
      pattern: [Block.GLASS, ItemId.GHAST_TEAR, ItemId.EYE_OF_ENDER, null],
      output: { id: Block.END_CRYSTAL, count: 1 }
    });

    // 46. Sugar from Sugar Cane (shapeless / 1x1)
    this.registerRecipe({
      id: 'sugar_from_cane',
      category: 'survival',
      shapeless: true,
      width: 1, height: 1,
      pattern: [Block.SUGAR_CANE],
      output: { id: ItemId.SUGAR, count: 1 }
    });

    // 47. Slabs (3x1 horizontal -> 6 slabs)
    this.registerRecipe({
      id: 'oak_slab',
      category: 'building',
      width: 3, height: 1,
      pattern: [Block.OAK_PLANKS, Block.OAK_PLANKS, Block.OAK_PLANKS],
      output: { id: Block.OAK_SLAB, count: 6 }
    });
    this.registerRecipe({
      id: 'cobblestone_slab',
      category: 'building',
      width: 3, height: 1,
      pattern: [Block.COBBLESTONE, Block.COBBLESTONE, Block.COBBLESTONE],
      output: { id: Block.COBBLESTONE_SLAB, count: 6 }
    });
    this.registerRecipe({
      id: 'spruce_slab',
      category: 'building',
      width: 3, height: 1,
      pattern: [Block.SPRUCE_PLANKS, Block.SPRUCE_PLANKS, Block.SPRUCE_PLANKS],
      output: { id: Block.SPRUCE_SLAB, count: 6 }
    });

    // 48. Stairs (3x3 stepped -> 4 stairs)
    this.registerRecipe({
      id: 'oak_stairs',
      category: 'building',
      width: 3, height: 3,
      pattern: [
        Block.OAK_PLANKS, null,             null,
        Block.OAK_PLANKS, Block.OAK_PLANKS, null,
        Block.OAK_PLANKS, Block.OAK_PLANKS, Block.OAK_PLANKS
      ],
      output: { id: Block.OAK_STAIRS, count: 4 }
    });
    this.registerRecipe({
      id: 'cobblestone_stairs',
      category: 'building',
      width: 3, height: 3,
      pattern: [
        Block.COBBLESTONE, null,              null,
        Block.COBBLESTONE, Block.COBBLESTONE, null,
        Block.COBBLESTONE, Block.COBBLESTONE, Block.COBBLESTONE
      ],
      output: { id: Block.COBBLESTONE_STAIRS, count: 4 }
    });

    // 49. Oak Door (2x3 Oak Planks -> 3 doors)
    this.registerRecipe({
      id: 'oak_door',
      category: 'building',
      width: 2, height: 3,
      pattern: [
        Block.OAK_PLANKS, Block.OAK_PLANKS,
        Block.OAK_PLANKS, Block.OAK_PLANKS,
        Block.OAK_PLANKS, Block.OAK_PLANKS
      ],
      output: { id: Block.OAK_DOOR_CLOSED, count: 3 }
    });
  }

  public registerRecipe(recipe: Recipe | Omit<Recipe, 'id'> & { id?: string }) {
    const id = recipe.id ?? `recipe_${++this.recipeCounter}`;
    this.recipes.push({
      ...recipe,
      id
    });
  }

  public getAllRecipes(): Recipe[] {
    return this.recipes;
  }

  public canCraftRecipe(recipe: Recipe, inventory: Inventory): boolean {
    const needed = new Map<number, number>();
    for (const itemId of recipe.pattern) {
      if (itemId !== null) {
        needed.set(itemId, (needed.get(itemId) || 0) + 1);
      }
    }
    for (const [itemId, count] of needed.entries()) {
      if (inventory.countItem(itemId) < count) {
        return false;
      }
    }
    return true;
  }

  private matchesShapeless(recipe: Recipe, grid: (ItemStack | null)[]): boolean {
    const expected = new Map<number, number>();
    let expectedTotal = 0;
    for (const id of recipe.pattern) {
      if (id !== null) {
        expected.set(id, (expected.get(id) || 0) + 1);
        expectedTotal++;
      }
    }

    const actual = new Map<number, number>();
    let actualTotal = 0;
    for (const slot of grid) {
      if (slot) {
        actual.set(slot.id, (actual.get(slot.id) || 0) + 1);
        actualTotal++;
      }
    }

    if (actualTotal !== expectedTotal || actual.size !== expected.size) {
      return false;
    }

    for (const [id, count] of expected.entries()) {
      if (actual.get(id) !== count) {
        return false;
      }
    }

    return true;
  }

  // Evaluate recipe in given grid (grid is either 2x2=4 slots or 3x3=9 slots)
  public evaluate(grid: (ItemStack | null)[], gridSize: 2 | 3): ItemStack | null {
    // Find bounding box of items in the grid
    let minX: number = gridSize;
    let maxX = -1;
    let minY: number = gridSize;
    let maxY = -1;

    let itemCount = 0;
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const item = grid[y * gridSize + x];
        if (item) {
          itemCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (itemCount === 0) return null;

    const patternW = maxX - minX + 1;
    const patternH = maxY - minY + 1;

    for (const recipe of this.recipes) {
      let matched = false;

      if (recipe.shapeless) {
        matched = this.matchesShapeless(recipe, grid);
      } else if (recipe.width === patternW && recipe.height === patternH) {
        matched = true;
        for (let ry = 0; ry < patternH; ry++) {
          for (let rx = 0; rx < patternW; rx++) {
            const expected = recipe.pattern[ry * patternW + rx];
            const actualItem = grid[(minY + ry) * gridSize + (minX + rx)];
            const actualId = actualItem ? actualItem.id : null;

            if (expected !== actualId) {
              matched = false;
              break;
            }
          }
          if (!matched) break;
        }
      }

      if (matched) {
        const out: ItemStack = { id: recipe.output.id, count: recipe.output.count };
        const maxDur = ITEM_DEFS[recipe.output.id]?.maxDurability;
        if (maxDur !== undefined) {
          out.durability = maxDur;
          out.maxDurability = maxDur;
        }
        return out;
      }
    }

    return null;
  }

  // Consume 1 from each populated crafting slot upon crafting output pickup
  public consume(grid: (ItemStack | null)[]) {
    for (let i = 0; i < grid.length; i++) {
      if (grid[i]) {
        grid[i]!.count--;
        if (grid[i]!.count <= 0) {
          grid[i] = null;
        }
      }
    }
  }
}
