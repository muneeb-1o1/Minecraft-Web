# Minecraft Web — Horizon Edition

A browser-based 3D voxel sandbox built with TypeScript, Three.js, and WebGL. Explore procedural worlds across the Overworld, Nether, and End, build with full and shaped blocks, craft, brew, tame wildlife, and switch between classic and PBR Horizon graphics directly in your browser.

## Play Online

- [**Play Latest (Horizon Edition) →**](https://minecraft-web-2nn.pages.dev/)
- [**Play Frozen v1.0.0 Milestone →**](https://a28f8a04.minecraft-web-2nn.pages.dev/) ([Release `v1.0.0-horizon-wildlife`](https://github.com/muneeb-1o1/Minecraft-Web/releases/tag/v1.0.0-horizon-wildlife))

No download or installation required. You can also launch the `v1.0.0` snapshot anytime from the in-game **Play v1.0.0** title menu button.

## Features

### World & Dimensions
- Procedurally generated multi-biome worlds (`Default`, `Flat`, and `Amplified`) with smooth biome transitions
- Three dimensions: **Overworld**, **Nether**, and **The End**
- Cross-chunk structures including Monster Dungeons (with active spawners), Desert Temples, and Nether Fortresses
- Water/lava fluid simulation, caves, ores, trees, and dynamic weather

### Horizon Graphics & Performance
- **6 quality tiers**: `Potato`, `Low`, `Medium`, `High`, `Ultra`, and `Cinematic`
- **4 one-click visual styles**:
  - **Horizon Photoreal (PBR)** — sky IBL reflections, crystal shallow water, parallax relief & volumetric clouds
  - **Vibrant Fantasy (BSL Glow)** — lush foliage, turquoise reefs, luminous ores & warm sunbeams
  - **Crisp Vanilla+ (Classic)** — authentic voxel colors, classic 3D clouds & clean water shimmer
  - **Filmic Cinema (Atmospheric)** — high-contrast grading, cool shadows & valley mist
- Distant Horizon LOD terrain ring, vertical sub-chunk meshing in Web Workers, procedural PBR texture atlas (albedo, normal, roughness, metalness), dynamic day/night sky dome, and held dynamic torchlight

### Survival, Building & Wildlife
- **Survival** and **Creative** modes (switchable from the Pause menu)
- Full block building plus **slabs, stairs, and interactive oak doors**
- Crafting (2×2 & 3×3), smelting, enchanting, potion brewing, chests, villager trading, redstone, beds, boats, minecarts, and advancements
- **Native wildlife & hostile mobs**: Cows, Pigs, Chickens, Sheep (shearable with wool regrowth), Wolves (tameable & sittable), Rabbits, Bees, Squids, Fish, Zombies, Creepers, Skeletons, Spiders, Endermen, Ghasts, Blazes, Iron Golems, Villagers, and the **Ender Dragon** boss encounter

### Persistence, Sharing & Mobile
- Automatic world persistence (IndexedDB + 30s autosave + Save & Quit)
- **`.mcweb` gzip export & import** from the **Select World** screen
- **Shareable world links** from the Pause menu (**Share World**)
- Streamlined flat menus across Title, Options, Pause, and unified Controls & Guide
- Responsive desktop & mobile touch controls (portrait and landscape)

## Controls

### Desktop
| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| `Space` / `Shift` | Jump / Sneak |
| Mouse | Look around |
| Left Click (Hold) | Mine / Attack |
| Right Click | Place block / Interact |
| `1`–`9` / Scroll | Select hotbar slot |
| `E` | Open inventory |
| `Q` | Drop held item |
| `F` / Double `Space` | Toggle flight (Creative) |
| `C` / `F5` | Switch camera view |
| `T` / `/` | Open chat & commands |
| `F1` | Toggle Photo Mode (hide HUD) |
| `F2` | Capture screenshot |
| `F3` | Toggle debug & performance overlay |
| `Esc` | Pause menu |

### Mobile / Touch
- **Swipe** to look, **pinch** to zoom camera
- **Tap** to place/use, **hold** to mine, **3-finger tap** to pause
- Touch controls auto-detect by default and can be toggled via **Options → Touch: Auto / ON / OFF**

## Share Link Parameters

Worlds can be launched directly via URL query parameters:

```text
https://minecraft-web-2nn.pages.dev/?seed=horizon&mode=survival&type=default&preset=medium&variant=photoreal
```

| Parameter | Values |
| --- | --- |
| `seed` | Any integer or string (hashed deterministically) |
| `name` | Custom world name (up to 40 characters) |
| `mode` | `survival`, `creative` |
| `type` | `default`, `flat`, `amplified` |
| `preset` | `potato`, `low`, `medium`, `high`, `ultra`, `cinematic` |
| `variant` | `photoreal`, `vibrant`, `vanilla-plus`, `filmic` |
| `edition` | `v1.0` (launch classic milestone mode locally) |

## Run Locally

Requires Node.js 18+:

```sh
npm install
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`).

### Scripts

```sh
npm run dev      # start local dev server
npm test         # run the automated test suite (tsx --test)
npm run build    # type-check (tsc) and build production bundle
npm run preview  # preview the production build locally
```

## Project Structure

```text
src/
├── audio/        # Procedural Web Audio sound & music synthesizer
├── config/       # Graphics tiers, visual styles, and URL share-link parser
├── entities/     # Mobs, Ender Dragon, projectiles, boats, minecarts
├── gameplay/     # Crafting, smelting, brewing, enchanting, redstone, weather, day/night
├── persistence/  # IndexedDB world storage v2 & .mcweb gzip archive import/export
├── player/       # Physics, AABB collision, desktop/touch controls, player model
├── render/       # WebGL render backend & capability detection
├── shaders/      # Post-processing pipeline (RTXPipeline) & atmospheric SkyDome
├── styles/       # Responsive HUD, modal, and mobile CSS
├── textures/     # Procedural PBR texture atlas generator
├── ui/           # MainMenu, Options, PauseMenu, HUD, Inventory & station GUIs
└── world/        # Chunks, Web Worker mesher, distant LODs, voxel lighting, terrain & fluids
```

## Built With

TypeScript, Vite, Three.js, WebGL, Web Workers, IndexedDB, and Web Audio API.

## Disclaimer

This is an independent, single-player browser project and is not affiliated with, endorsed by, or associated with Mojang AB or Microsoft.
