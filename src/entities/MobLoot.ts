import { Block, ItemId } from '../world/BlockTypes';

export enum MobType {
  COW = 'cow',
  PIG = 'pig',
  SHEEP = 'sheep',
  CHICKEN = 'chicken',
  VILLAGER = 'villager',
  ZOMBIE = 'zombie',
  CREEPER = 'creeper',
  ZOMBIE_PIGMAN = 'zombie_pigman',
  GHAST = 'ghast',
  BLAZE = 'blaze',
  FISH = 'fish',
  COD = 'cod',
  SALMON = 'salmon',
  IRON_GOLEM = 'iron_golem',
  SKELETON = 'skeleton',
  SPIDER = 'spider',
  ENDERMAN = 'enderman',
  ENDER_DRAGON = 'ender_dragon',
  WOLF = 'wolf',
  RABBIT = 'rabbit',
  BEE = 'bee',
  SQUID = 'squid',
}

export interface MobDrop {
  id: number;
  count: number;
}

export function getMobDeathDrops(type: MobType, isSheared: boolean = false): MobDrop[] {
  const drops: MobDrop[] = [];
  const pushDrop = (id: number, count: number) => {
    if (count > 0) drops.push({ id, count });
  };

  switch (type) {
    case MobType.COW:
      pushDrop(ItemId.RAW_BEEF, 1 + Math.floor(Math.random() * 3));
      pushDrop(ItemId.LEATHER, Math.floor(Math.random() * 2));
      break;
    case MobType.PIG:
      pushDrop(ItemId.PORKCHOP, 1 + Math.floor(Math.random() * 2));
      break;
    case MobType.SHEEP:
      if (!isSheared) {
        pushDrop(ItemId.WOOL, 1 + Math.floor(Math.random() * 2));
      }
      pushDrop(ItemId.RAW_BEEF, 1);
      break;
    case MobType.CHICKEN:
      pushDrop(ItemId.FEATHER, 1 + Math.floor(Math.random() * 2));
      pushDrop(ItemId.RAW_CHICKEN, 1);
      break;
    case MobType.VILLAGER:
      if (Math.random() < 0.5) pushDrop(ItemId.EMERALD, 1);
      break;
    case MobType.ZOMBIE:
      pushDrop(ItemId.ROTTEN_FLESH, 1 + Math.floor(Math.random() * 2));
      break;
    case MobType.CREEPER:
      pushDrop(ItemId.GUNPOWDER, 1 + Math.floor(Math.random() * 2));
      break;
    case MobType.ZOMBIE_PIGMAN:
      pushDrop(ItemId.GOLD_NUGGET, 1 + Math.floor(Math.random() * 3));
      pushDrop(ItemId.ROTTEN_FLESH, 1 + Math.floor(Math.random() * 2));
      if (Math.random() < 0.2) pushDrop(ItemId.GOLD_INGOT, 1);
      break;
    case MobType.GHAST:
      pushDrop(ItemId.GHAST_TEAR, 1);
      pushDrop(ItemId.GUNPOWDER, 1 + Math.floor(Math.random() * 2));
      break;
    case MobType.BLAZE:
      pushDrop(ItemId.BLAZE_ROD, 1 + Math.floor(Math.random() * 2));
      break;
    case MobType.SKELETON:
      pushDrop(ItemId.BONE, 1 + Math.floor(Math.random() * 2));
      pushDrop(ItemId.ARROW, 1 + Math.floor(Math.random() * 3));
      break;
    case MobType.SPIDER:
      pushDrop(ItemId.STRING, 1 + Math.floor(Math.random() * 2));
      if (Math.random() < 0.35) pushDrop(ItemId.SPIDER_EYE, 1);
      break;
    case MobType.ENDERMAN:
      pushDrop(ItemId.ENDER_PEARL, 1 + (Math.random() < 0.35 ? 1 : 0));
      break;
    case MobType.ENDER_DRAGON:
      pushDrop(ItemId.DRAGON_EGG, 1);
      break;
    case MobType.FISH:
    case MobType.COD:
    case MobType.SALMON:
      pushDrop(ItemId.RAW_FISH, 1 + (Math.random() < 0.3 ? 1 : 0));
      break;
    case MobType.IRON_GOLEM:
      pushDrop(ItemId.IRON_INGOT, 3 + Math.floor(Math.random() * 3));
      break;
    case MobType.WOLF:
      break;
    case MobType.RABBIT:
      if (Math.random() < 0.65) pushDrop(ItemId.LEATHER, 1);
      break;
    case MobType.BEE:
      break;
    case MobType.SQUID:
      pushDrop(ItemId.COAL, 1 + Math.floor(Math.random() * 2));
      break;
  }

  return drops;
}

export function getMobFavoredFoods(type: MobType): number[] {
  switch (type) {
    case MobType.COW:
    case MobType.SHEEP:
      return [ItemId.WHEAT];
    case MobType.CHICKEN:
      return [ItemId.WHEAT_SEEDS];
    case MobType.PIG:
      return [ItemId.APPLE, ItemId.BREAD, (ItemId as unknown as Record<string, number>).CARROT || 174];
    case MobType.WOLF:
      return [ItemId.BONE, ItemId.RAW_BEEF, ItemId.PORKCHOP];
    case MobType.RABBIT:
      return [ItemId.WHEAT, ItemId.APPLE, Block.DANDELION];
    case MobType.BEE:
      return [Block.POPPY, Block.DANDELION, Block.BLUE_ORCHID, Block.PINK_BLOSSOM];
    default:
      return [];
  }
}
