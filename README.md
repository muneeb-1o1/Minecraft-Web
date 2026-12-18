<div align="center">

# Minecraft Web — Horizon Edition

**A full-featured 3D voxel sandbox running natively in your browser.**  
Three dimensions, Horizon PBR shaders, 26-chunk distant terrain, held dynamic torchlight, native wildlife, brewing, and desktop + mobile touch controls — zero installation required.

[![Play Live](https://img.shields.io/badge/Play%20Live-Horizon%20Edition-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://minecraft-web-2nn.pages.dev/)
[![CI](https://img.shields.io/github/actions/workflow/status/muneeb-1o1/Minecraft-Web/ci.yml?branch=main&style=for-the-badge&label=Build%20%26%20Tests)](https://github.com/muneeb-1o1/Minecraft-Web/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/muneeb-1o1/Minecraft-Web?style=for-the-badge&color=2ea44f&label=Milestone)](https://github.com/muneeb-1o1/Minecraft-Web/releases/tag/v1.0.0-horizon-wildlife)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.3-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](#built-with)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL-000000?style=for-the-badge&logo=threedotjs&logoColor=white)](#built-with)

[Play Latest](https://minecraft-web-2nn.pages.dev/) &nbsp;•&nbsp; [Play v1.0.0 Snapshot](https://a28f8a04.minecraft-web-2nn.pages.dev/) &nbsp;•&nbsp; [Showcase](#showcase) &nbsp;•&nbsp; [Visual Styles](#visual-styles--quality-tiers) &nbsp;•&nbsp; [Controls](#controls) &nbsp;•&nbsp; [Run Locally](#run-locally)

<br />

<a href="https://minecraft-web-2nn.pages.dev/">
  <img src="docs/screenshots/gameplay-preview.gif" alt="Minecraft Web Horizon Edition — Live WebGL gameplay showing native wildlife in cherry meadows, golden-hour Horizon LOD sunset timelapse, and nighttime held dynamic torchlight with interactive oak doors" width="100%" />
</a>

<sub><em>Real-time WebGL gameplay captured directly in the browser — click the preview above to launch immediately.</em></sub>

</div>

---

## Showcase

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/hero-horizon.jpg" alt="Crystal PBR River Reflections and Multi-Biome Terrain" width="100%" />
      <br />
      <strong>PBR Water Reflections &amp; Smooth Biomes</strong>
      <br />
      Procedural PBR atlas (albedo, normal, roughness, metalness) with sky IBL reflections, lotus rivers, and smoothstep biome transitions.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/showcase-golden-sunset.jpg" alt="Filmic Golden Hour Sunset across 26-Chunk Horizon LOD Mountains" width="100%" />
      <br />
      <strong>Horizon LODs &amp; Volumetric Sky</strong>
      <br />
      Seamless 26-chunk continuous mountain horizons backed by a 560m atmospheric sky dome, volumetric clouds, and golden-hour sun shafts.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/showcase-wildlife.jpg" alt="Cherry Blossom Meadow with Tamed Wolves, Sheep, Rabbit, and Bee" width="100%" />
      <br />
      <strong>Living World &amp; Native Wildlife</strong>
      <br />
      Cherry blossom meadows teeming with tameable &amp; sittable Wolves, shearable Sheep with wool regrowth, Bees, Rabbits, Fish, and Squids.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/showcase-torch-shapes.jpg" alt="Oak Cottage built with Slabs, Stairs, and Interactive Doors illuminated by Held Torchlight" width="100%" />
      <br />
      <strong>Shaped Blocks &amp; Held Torchlight</strong>
      <br />
      Build with slabs, stairs, and interactive oak doors — hold a torch at night to dynamically cast warm light across nearby architecture.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/showcase-end-dragon.jpg" alt="The End Dimension with Obsidian Towers, End Crystals, and Ender Dragon Boss Fight" width="100%" />
      <br />
      <strong>Three Dimensions &amp; Boss Encounter</strong>
      <br />
      Explore the Overworld, Nether, and The End to shatter healing End Crystals and battle the Ender Dragon.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/showcase-title-menu.jpg" alt="Minecraft Web Horizon Edition Title Screen over Sunset 3D Vista" width="100%" />
      <br />
      <strong>Instant Launch &amp; Streamlined Menus</strong>
      <br />
      1-click Quick Play over a live 3D dusk vista, flat single-screen Options, unified Controls &amp; Guide, and frozen <code>v1.0.0</code> launcher.
    </td>
  </tr>
</table>

---

## Core Capabilities

| Engine, World & Graphics | Survival, Building & Persistence |
| --- | --- |
| **3 Full Dimensions**: Overworld (`Default`, `Flat`, `Amplified`), Nether, and The End | **Survival & Creative**: Live game mode switching from the Pause menu |
| **Co-op Rooms**: Host or join a shared world with a six-character room code and invite link | **Local Worlds**: Keep browser saves or export a `.mcweb` archive |
| **Cross-Chunk Structures**: Monster Dungeons with active spawners, Desert Temples & Nether Fortresses | **Full Progression**: 2×2 & 3×3 crafting, smelting, enchanting, potion brewing & villager trading |
| **Horizon Rendering Pipeline**: Web Worker vertical sub-chunks, Distant LOD terrain ring, procedural PBR atlas (`albedo` / `normal` / `roughness` / `metalness`) | **Shaped & Interactive Blocks**: Half-slabs, stairs, oak doors, chests, redstone, beds, boats & minecarts |
| **Dynamic Atmosphere**: 24-hour celestial orbit, dynamic weather, water/lava fluid simulation, shadows & held torchlight | **World Continuity**: IndexedDB v3 saves, 30s autosave, `.mcweb` gzip export/import & instant URL share links |
| **Procedural Audio Engine**: 100% Web Audio API sound effects & ambient music synthesis | **Play Anywhere**: Desktop mouse/keyboard + responsive portrait & landscape touch controls |

---

## Visual Styles & Quality Tiers

Switch live between **4 curated visual styles** and **6 performance presets** (`Potato`, `Low`, `Medium`, `High`, `Ultra`, `Cinematic`) from **Options** — or launch straight into any style via 1-click links:

| Visual Style | Look & Atmosphere | Launch |
| --- | --- | --- |
| **Horizon Photoreal (PBR)** | Physical sky IBL reflections, crystal shallow water, parallax surface relief & volumetric clouds | [Play Photoreal →](https://minecraft-web-2nn.pages.dev/?variant=photoreal) |
| **Vibrant Fantasy (BSL Glow)** | Saturated emerald foliage, turquoise reefs, luminous ores & warm golden sunbeams | [Play Vibrant →](https://minecraft-web-2nn.pages.dev/?variant=vibrant) |
| **Crisp Vanilla+ (Classic)** | Authentic classic voxel palette, crisp block clouds & clean water shimmer | [Play Vanilla+ →](https://minecraft-web-2nn.pages.dev/?variant=vanilla-plus) |
| **Filmic Cinema (Atmospheric)** | High-contrast cinema grading, cool deep shadows, valley mist & dramatic light shafts | [Play Filmic →](https://minecraft-web-2nn.pages.dev/?variant=filmic) |

---

## Controls

<table>
  <tr>
    <td width="58%" valign="top">

**Desktop (Keyboard & Mouse)**

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| `Space` / `Shift` | Jump / Sneak |
| `Mouse` | Look around |
| `Left Click` (Hold) | Mine / Attack |
| `Right Click` | Place block / Interact |
| `1`–`9` / `Scroll` | Select hotbar slot |
| `E` | Open inventory & crafting |
| `Q` | Drop held item |
| `F` / Double `Space` | Toggle flight (Creative) |
| `C` / `F5` | Switch camera view |
| `T` / `/` | Chat & builder commands (`/setblock`, `/fill`, `/clone`, `/undo`) |
| `F1` / `F2` / `F3` | Photo Mode / Screenshot / Debug HUD |
| `Esc` | Pause menu |

*All desktop keybinds can be customized under **Options / Controls**, and W3C Standard **Gamepads** are supported automatically.*

</td>
    <td width="42%" valign="top">

**Mobile & Touch**

- **Swipe** to look around
- **Pinch** to zoom camera
- **Tap** to place / interact
- **Hold** to mine / break blocks
- **3-Finger Tap** to pause
- **Fullscreen** & **Rotate View** quick pills on Title, HUD & Pause
- Toggle auto-detection anytime under **Options → Touch: Auto / ON / OFF**

</td>
  </tr>
</table>

---

## Run Locally

Requires **Node.js 18+**:

```sh
git clone https://github.com/muneeb-1o1/Minecraft-Web.git
cd Minecraft-Web
npm install
npm run dev
```

Open the local URL printed by Vite (typically `http://localhost:5173`).

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite development server with HMR |
| `npm test` | Run the automated test suite (`tsx --test`) |
| `npm run build` | Type-check (`tsc`) and build the precompressed production bundle |
| `npm run smoke` | Run the headless Chrome SwiftShader WebGL smoke benchmark against `dist/` |
| `npm run preview` | Preview the production build locally |

---

## Advanced Reference

<details>
<summary><strong>URL Share-Link Query Parameters</strong> — Launch custom seeds, modes &amp; visual styles directly via URL</summary>

<br />

```text
https://minecraft-web-2nn.pages.dev/?seed=horizon&mode=survival&type=default&preset=medium&variant=photoreal
```

| Parameter | Accepted Values |
| --- | --- |
| `seed` | Any integer or string (strings are hashed deterministically) |
| `name` | Custom world name (up to 40 characters) |
| `mode` | `survival`, `creative` |
| `type` | `default`, `flat`, `amplified` |
| `preset` | `potato`, `low`, `medium`, `high`, `ultra`, `cinematic` |
| `variant` | `photoreal`, `vibrant`, `vanilla-plus`, `filmic` |
| `edition` | `v1.0` (launch frozen milestone mode in-tab) |

</details>

<details>
<summary><strong>Project Architecture (<code>src/</code>)</strong> — Modular TypeScript codebase breakdown</summary>

<br />

```text
src/
├── audio/        # Procedural Web Audio sound & music synthesizer
├── config/       # Graphics tiers, visual styles & URL share-link parser
├── core/         # SimulationClock, seeded Mulberry32 Rng & DisposableBag lifecycle
├── entities/     # Mobs (seeded + LOD), Ender Dragon boss AI, arrows, boats & minecarts
├── gameplay/     # Crafting, smelting, brewing, enchanting, redstone, weather, sky & builder commands
├── multiplayer/  # Co-op transport bridge, authority validation, reach guard & Opus voice
├── persistence/  # IndexedDB world storage v3 & .mcweb gzip archive import/export
├── player/       # Physics, AABB collision, rebindable Keybinds, Gamepad, touch & desktop controls
├── render/       # WebGL render backend & capability detection
├── shaders/      # Post-processing pipeline (RTXPipeline) & atmospheric SkyDome
├── styles/       # Responsive HUD, accessibility (reduced motion / high contrast / GUI scale) & CSS
├── textures/     # Procedural PBR texture atlas generator
├── ui/           # MainMenu, Options (JSON export/import), PauseMenu, HUD & station GUIs
└── world/        # 256-height chunks, 12 biomes, Web Worker mesher, distant LODs, lighting & fluids
```

</details>

<details>
<summary><strong>Milestone Snapshots</strong> — Play or inspect archived versions</summary>

<br />

- **Live Latest (`main`)**: [`minecraft-web-2nn.pages.dev`](https://minecraft-web-2nn.pages.dev/)
- **v1.0.0 Horizon Wildlife Milestone**: [`a28f8a04.minecraft-web-2nn.pages.dev`](https://a28f8a04.minecraft-web-2nn.pages.dev/) • [`Release v1.0.0-horizon-wildlife`](https://github.com/muneeb-1o1/Minecraft-Web/releases/tag/v1.0.0-horizon-wildlife) (also accessible anytime via **Play v1.0.0** in the main menu)

</details>

---

## Built With

[TypeScript](https://www.typescriptlang.org/) • [Three.js](https://threejs.org/) • [Vite](https://vitejs.dev/) • WebGL • Web Workers • IndexedDB • Web Audio API

---

<sub>This is an independent browser voxel sandbox project and is not affiliated with, endorsed by, or associated with Mojang AB or Microsoft.</sub>
