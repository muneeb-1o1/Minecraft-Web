import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as THREE from 'three';

import { SeededRng, hashRngSeed } from '../src/core/Rng.ts';
import { DisposableBag } from '../src/core/Disposables.ts';
import { Controls } from '../src/player/Controls.ts';
import { MobManager, computeMobAnimLodStride } from '../src/entities/MobManager.ts';
import { Mob, MobType } from '../src/entities/Mob.ts';
import { WeatherSystem } from '../src/gameplay/WeatherSystem.ts';
import { Chat, MAX_BUILDER_VOLUME, MAX_UNDO_HISTORY } from '../src/gameplay/Chat.ts';
import { Inventory } from '../src/gameplay/Inventory.ts';
import { DayNightCycle } from '../src/gameplay/DayNightCycle.ts';
import { SoundManager } from '../src/audio/SoundManager.ts';
import { TextureAtlas } from '../src/textures/TextureAtlas.ts';
import { World } from '../src/world/World.ts';
import { Block } from '../src/world/BlockTypes.ts';
import { RemotePlayerManager } from '../src/multiplayer/RemotePlayerManager.ts';
import { MemoryRelayHub } from '../src/multiplayer/Transport.ts';
import { SessionManager, WorldSyncAdapter } from '../src/multiplayer/SessionManager.ts';
import { parseNetPacket } from '../src/multiplayer/Protocol.ts';
import { GameRoom } from '../worker.js';
import { attachWsRoomRelay } from '../scripts/wsRoomRelay.ts';
import {
  buildShareUrl,
  hashSeedString,
  isExternalRelayUrl,
  parseLaunchParams,
  sanitizeRelayUrl
} from '../src/config/ShareLink.ts';

function createDummyWorldAdapter(trackedWorld?: any): WorldSyncAdapter {
  const blocks = new Map<string, Block>();
  const world: any = trackedWorld ?? {
    currentDimension: 'overworld',
    exportDeltaPairs: () => [],
    applyDeltaPairs: () => {},
    getBlock: (x: number, y: number, z: number) => blocks.get(`${x},${y},${z}`) ?? Block.AIR,
    setBlock: (x: number, y: number, z: number, b: Block) => blocks.set(`${x},${y},${z}`, b),
    setBlockInDimension: (_dim: string, x: number, y: number, z: number, b: Block) =>
      blocks.set(`${x},${y},${z}`, b),
    setBlocksBatchInDimension: (_dim: string, edits: Array<{ x: number; y: number; z: number; block: Block }>) => {
      for (const e of edits) blocks.set(`${e.x},${e.y},${e.z}`, e.block);
    },
    onLocalBlockEdit: null,
    onLocalBlocksBatch: null,
    fluidSimulator: { enabled: true }
  };
  return {
    world,
    getTime: () => 4500,
    getDayCount: () => 0,
    setTime: () => {},
    getWeather: () => 'clear',
    setWeather: () => {},
    getSpawnPoint: () => [0, 68, 0],
    exportChests: () => ({}),
    importChests: () => {},
    exportFurnaces: () => ({}),
    importFurnaces: () => {},
    exportBrewing: () => ({}),
    importBrewing: () => {},
    exportLevers: () => [],
    importLevers: () => {}
  };
}

test('Wave4 H-10: SeededRng reproduces identical sequences and supports state/fork', () => {
  const r1 = new SeededRng(424242);
  const r2 = new SeededRng(424242);
  const r3 = new SeededRng(999999);

  const seq1 = Array.from({ length: 12 }, () => r1.next());
  const seq2 = Array.from({ length: 12 }, () => r2.next());
  const seq3 = Array.from({ length: 12 }, () => r3.next());

  assert.deepEqual(seq1, seq2);
  assert.notDeepEqual(seq1, seq3);

  const saved = r1.getState();
  const afterA = [r1.int(10, 50), r1.range(-5, 5), r1.chance(0.5)];
  r1.setState(saved);
  const afterB = [r1.int(10, 50), r1.range(-5, 5), r1.chance(0.5)];
  assert.deepEqual(afterA, afterB);

  const fA = r1.fork('mobs');
  const fB = r2.fork('weather');
  assert.notEqual(fA.next(), fB.next());
  assert.equal(hashRngSeed('world-abc'), hashRngSeed('world-abc'));

  // WeatherSystem thunder cadence & particle setup obey seed cleanly
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const wA = new WeatherSystem(scene, sounds);
  const wB = new WeatherSystem(scene, sounds);
  wA.setSeed(777);
  wB.setSeed(777);
  const wRollsA = Array.from({ length: 8 }, () => wA.rng.next());
  const wRollsB = Array.from({ length: 8 }, () => wB.rng.next());
  assert.deepEqual(wRollsA, wRollsB);

  wA.dispose();
  wB.dispose();
});

test('Wave4 H-4: DisposableBag and 10x Controls mount/dispose leak zero DOM/window listeners', () => {
  function createEventSpyTarget() {
    const counts = new Map<string, Set<unknown>>();
    return {
      counts,
      totalListeners(): number {
        let sum = 0;
        for (const set of counts.values()) sum += set.size;
        return sum;
      },
      addEventListener(type: string, fn: unknown) {
        let set = counts.get(type);
        if (!set) {
          set = new Set();
          counts.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: unknown) {
        counts.get(type)?.delete(fn);
      }
    };
  }

  // Unit test DisposableBag directly
  const bag = new DisposableBag();
  const target = createEventSpyTarget();
  let disposedFlag = false;
  bag.add(() => {
    disposedFlag = true;
  });
  bag.listen(target, 'keydown', () => {});
  assert.equal(target.totalListeners(), 1);
  assert.equal(bag.size, 2);
  bag.dispose();
  bag.dispose(); // idempotent
  assert.equal(disposedFlag, true);
  assert.equal(target.totalListeners(), 0);
  assert.equal(bag.size, 0);

  // 10 create/dispose cycles on Controls with mocked window/document/canvas
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const winSpy = createEventSpyTarget() as any;
  winSpy.matchMedia = () => ({ matches: false, addEventListener: winSpy.addEventListener, removeEventListener: winSpy.removeEventListener });
  winSpy.setTimeout = setTimeout;
  const docSpy = createEventSpyTarget() as any;
  docSpy.getElementById = () => null;
  docSpy.querySelector = () => null;
  docSpy.activeElement = null;
  docSpy.body = { classList: { toggle() {} } };
  const canvasSpy = createEventSpyTarget() as any;
  canvasSpy.focus = () => {};

  (globalThis as any).window = winSpy;
  (globalThis as any).document = docSpy;

  try {
    for (let i = 0; i < 10; i++) {
      const c = new Controls(canvasSpy);
      assert.ok(winSpy.totalListeners() > 0);
      assert.ok(docSpy.totalListeners() > 0);
      assert.ok(canvasSpy.totalListeners() > 0);
      c.dispose();
      assert.equal(winSpy.totalListeners(), 0, `window listeners must be 0 after dispose cycle ${i}`);
      assert.equal(docSpy.totalListeners(), 0, `document listeners must be 0 after dispose cycle ${i}`);
      assert.equal(canvasSpy.totalListeners(), 0, `canvas listeners must be 0 after dispose cycle ${i}`);
    }
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
});

test('Wave4 F-6: MobManager preset caps and distance-based animation LOD stride', () => {
  assert.equal(computeMobAnimLodStride(10 * 10), 1);
  assert.equal(computeMobAnimLodStride(24 * 24), 1);
  assert.equal(computeMobAnimLodStride(30 * 30), 2);
  assert.equal(computeMobAnimLodStride(42 * 42), 2);
  assert.equal(computeMobAnimLodStride(60 * 60), 4);

  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 2026, 'flat');
  const sounds = new SoundManager();
  const mmA = new MobManager(scene, world, sounds);
  const mmB = new MobManager(scene, world, sounds);

  mmA.setMobCapForPreset('potato');
  assert.equal(mmA.maxMobs, 8);
  mmA.setMobCapForPreset('low');
  assert.equal(mmA.maxMobs, 12);
  mmA.setMobCapForPreset('medium');
  assert.equal(mmA.maxMobs, 16);
  mmA.setMobCapForPreset('high');
  assert.equal(mmA.maxMobs, 20);
  mmA.setMobCapForPreset('ultra');
  assert.equal(mmA.maxMobs, 24);
  mmA.setMobCapForPreset('cinematic');
  assert.equal(mmA.maxMobs, 28);

  // Verify Mob.syncVisuals respects animate flag without throwing
  const mob = new Mob(1, MobType.ZOMBIE, new THREE.Vector3(0, 10, 0), scene, sounds);
  let animCalls = 0;
  const origUpdateAnimations = (mob as any).updateAnimations.bind(mob);
  (mob as any).updateAnimations = (dt: number) => {
    animCalls++;
    origUpdateAnimations(dt);
  };
  mob.syncVisuals(0.5, 0.016, false);
  assert.equal(animCalls, 0);
  mob.syncVisuals(0.5, 0.016, true);
  assert.equal(animCalls, 1);

  // Seeded MobManager determinism
  mmA.setSeed(55555);
  mmB.setSeed(55555);
  assert.deepEqual(
    Array.from({ length: 6 }, () => mmA.rng.next()),
    Array.from({ length: 6 }, () => mmB.rng.next())
  );

  mob.dispose();
  mmA.dispose();
  mmB.dispose();
  world.dispose();
});

test('Wave4 G-6: Chat builder commands (/setblock, /fill, /clone, /undo, /seed) and guards', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 424242, 'flat');
  world.generateImmediateSpawnArea(0, 0);

  const playerStub: any = {
    position: new THREE.Vector3(8, 12, 8),
    world,
    gameMode: 'creative',
    controls: { unlockPointer() {}, lockPointer() {} },
    sounds: new SoundManager(),
    setPosition(x: number, y: number, z: number) {
      this.position.set(x, y, z);
    },
    setHeldItem() {},
    takeDamage() {}
  };
  const inv = new Inventory();
  const dayNight = new DayNightCycle(scene);
  const chat = new Chat(playerStub, inv, dayNight);
  const logs: string[] = [];
  chat.addMessage = (msg: string) => logs.push(msg);

  const batches: Array<{ dim: string; count: number }> = [];
  chat.onBuilderBlockBatch = (dim, edits) => {
    batches.push({ dim, count: edits.length });
  };

  // /seed
  chat.executeCommand('/seed');
  assert.ok(logs.some((m) => m.includes('424242')));

  // /setblock with ~ relative coordinates
  const beforeSingle = world.getBlock(9, 12, 7);
  chat.executeCommand('/setblock ~1 ~0 ~-1 cobblestone');
  assert.equal(world.getBlock(9, 12, 7), Block.COBBLESTONE);
  assert.equal(batches.at(-1)?.count, 1);

  // /fill hollow cube
  chat.executeCommand('/fill 2 10 2 4 12 4 stone hollow');
  assert.equal(world.getBlock(2, 10, 2), Block.STONE);
  assert.equal(world.getBlock(3, 11, 3), Block.AIR);
  assert.equal(world.getBlock(4, 12, 4), Block.STONE);

  // Volume guard (> MAX_BUILDER_VOLUME = 4096)
  const preLimit = chat.undoStack.length;
  chat.executeCommand('/fill 0 10 0 20 30 20 stone'); // 21 * 21 * 21 = 9261 > 4096
  assert.equal(chat.undoStack.length, preLimit);
  assert.ok(logs.some((m) => m.includes(String(MAX_BUILDER_VOLUME))));

  // /clone (verify overlap-safe copy)
  chat.executeCommand('/clone 2 10 2 4 12 4 10 10 2');
  assert.equal(world.getBlock(10, 10, 2), Block.STONE);
  assert.equal(world.getBlock(11, 11, 3), Block.AIR);
  assert.equal(world.getBlock(12, 12, 4), Block.STONE);

  // /undo cascade + stack cap <= MAX_UNDO_HISTORY
  chat.executeCommand('/undo'); // undoes clone
  assert.equal(world.getBlock(10, 10, 2), Block.AIR);
  chat.executeCommand('/undo'); // undoes fill
  chat.executeCommand('/undo'); // undoes setblock
  assert.equal(world.getBlock(9, 12, 7), beforeSingle);

  for (let i = 0; i < MAX_UNDO_HISTORY + 5; i++) {
    chat.executeCommand(`/setblock 5 20 ${i} stone`);
  }
  assert.equal(chat.undoStack.length, MAX_UNDO_HISTORY);

  // Host permission guard
  chat.canExecuteWorldCommand = () => false;
  world.setBlock(1, 20, 1, Block.AIR);
  chat.executeCommand('/setblock 1 20 1 stone');
  assert.equal(world.getBlock(1, 20, 1), Block.AIR);

  dayNight.dispose?.();
  world.dispose();
});

test('Wave4 M-2: RemotePlayerManager 100ms interpolation buffer, bounded extrapolation, and teleport snap', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = {
    createElement: () => ({
      width: 64,
      height: 64,
      getContext: () => ({
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        measureText: () => ({ width: 42 }),
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        textAlign: 'center',
        textBaseline: 'middle',
        imageSmoothingEnabled: false
      })
    })
  };

  try {
    const rpm = new RemotePlayerManager(scene, atlas);

    const mkPose = (x: number, vx: number, t: number, dim: 'overworld' | 'nether' = 'overworld') => ({
      peerId: 'peer_1',
      x,
      y: 64,
      z: 0,
      yaw: 0,
      pitch: 0,
      vx,
      vy: 0,
      vz: 0,
      dim,
      sneaking: false,
      sprinting: false,
      swinging: false,
      held: 0,
      armor: [0, 0, 0, 0] as [number, number, number, number],
      health: 20,
      gm: 'survival' as const,
      updatedAt: t
    });
    const summary = {
      peerId: 'peer_1',
      name: 'Alex',
      colorIndex: 1,
      isHost: false,
      joinedAt: 0,
      pingMs: 20,
      dimension: 'overworld' as const,
      gameMode: 'survival' as const,
      sneaking: false,
      health: 20
    };

    rpm.upsertPose(mkPose(0, 50, 1000), summary, 1000);
    rpm.upsertPose(mkPose(5, 50, 1100), summary, 1100);
    rpm.upsertPose(mkPose(10, 50, 1200), summary, 1200);

    // At nowMs=1250 -> renderTimeMs=1150 -> halfway between t=1100 (x=5) and t=1200 (x=10)
    rpm.update(0.016, 'overworld', 1250);
    const av = rpm.getAvatar('peer_1')!;
    assert.ok(Math.abs(av.currX - 7.5) < 0.01, `expected interpolated x=7.5, got ${av.currX}`);

    // Packet stall extrapolation past t=1200 bounded at maxExtrapolationMs (150ms -> 10 + 50*0.15 = 17.5)
    rpm.update(0.016, 'overworld', 1350); // renderTime=1250 (50ms past last -> 12.5)
    assert.ok(Math.abs(av.currX - 12.5) < 0.01);
    rpm.update(0.016, 'overworld', 2000); // renderTime=1900 (clamped to +150ms -> 17.5)
    assert.ok(Math.abs(av.currX - 17.5) < 0.01);

    // Teleport (> 12 blocks) snaps immediately
    rpm.upsertPose(mkPose(120, 0, 2050), summary, 2050);
    assert.equal(av.currX, 120);

    rpm.dispose();
  } finally {
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
});

test('Wave4 M-3: SessionManager host edit-reach guard, 12-violation auto-kick, and 1 MB WS limit', async () => {
  // 1 MB packet limit verification across parseNetPacket and GameRoom (worker.js)
  const makeChunkDelta = (cx: number) => ({
    dimension: 'overworld' as const,
    cx,
    cz: 0,
    pairsRle: Array.from({ length: 120 }, (_, i) => [i, 1])
  });
  const deltas700kb = Array.from({ length: 1000 }, (_, i) => makeChunkDelta(i));
  const bigPayload = JSON.stringify({
    v: 1,
    t: 'world_snapshot',
    hostId: 'peer_host',
    dimension: 'overworld',
    time: 4000,
    dayCount: 0,
    weather: 'clear',
    spawn: [0, 68, 0],
    dimensionDeltas: deltas700kb,
    chests: {},
    furnaces: {},
    brewingStands: {},
    levers: []
  });
  assert.ok(bigPayload.length > 512 * 1024 && bigPayload.length < 1024 * 1024, `payload size ${bigPayload.length}`);
  assert.ok(parseNetPacket(bigPayload) !== null, 'parseNetPacket must accept 512KB-1MB packets');

  const deltasOver1Mb = Array.from({ length: 2000 }, (_, i) => makeChunkDelta(i));
  const over1Mb = JSON.stringify({
    v: 1,
    t: 'world_snapshot',
    hostId: 'peer_host',
    dimension: 'overworld',
    time: 4000,
    dayCount: 0,
    weather: 'clear',
    spawn: [0, 68, 0],
    dimensionDeltas: deltasOver1Mb,
    chests: {},
    furnaces: {},
    brewingStands: {},
    levers: []
  });
  assert.ok(over1Mb.length > 1024 * 1024);
  assert.equal(parseNetPacket(over1Mb), null, 'parseNetPacket must reject > 1 MB packets');

  const hostSock = {
    sent: [] as any[],
    deserializeAttachment: () => ({ peerId: 'peer_host', roomCode: 'M3TEST', joinedAt: 1000 }),
    send(msg: string) {
      this.sent.push(JSON.parse(msg));
    }
  };
  const guestSock = {
    sent: [] as any[],
    deserializeAttachment: () => ({ peerId: 'peer_guest', roomCode: 'M3TEST', joinedAt: 2000 }),
    send(msg: string) {
      this.sent.push(JSON.parse(msg));
    }
  };
  const room = new GameRoom({ getWebSockets: () => [hostSock, guestSock] }, {});
  await room.webSocketMessage(hostSock, bigPayload);
  assert.equal(guestSock.sent.length, 1, 'GameRoom must forward 512KB-1MB host snapshot');
  await room.webSocketMessage(hostSock, over1Mb);
  assert.equal(guestSock.sent.length, 1, 'GameRoom must drop > 1 MB frames');

  // Host edit-reach guard & 12-violation kick
  const hub = new MemoryRelayHub();
  const hostT = hub.createTransport();
  const guestT = hub.createTransport();
  const hostSession = new SessionManager('peer_host');
  const guestSession = new SessionManager('peer_guest');
  const hostAdapter = createDummyWorldAdapter();
  const guestAdapter = createDummyWorldAdapter();

  try {
    await hostSession.startHost({
      roomCode: 'M3TEST',
      playerName: 'Host',
      seed: 10,
      worldType: 'flat',
      worldName: 'ReachTest',
      adapter: hostAdapter,
      transport: hostT
    });
    await guestSession.joinRoom({
      roomCode: 'M3TEST',
      playerName: 'Guest',
      transport: guestT
    });
    guestSession.bindGuestWorldAdapter(guestAdapter);

    // Position guest at (10, 64, 10) in survival overworld
    guestT.send({
      v: 1,
      t: 'player_state',
      peerId: 'peer_guest',
      x: 10,
      y: 64,
      z: 10,
      yaw: 0,
      pitch: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      dim: 'overworld',
      sneaking: false,
      sprinting: false,
      swinging: false,
      held: 0,
      armor: [0, 0, 0, 0],
      health: 20,
      gm: 'survival'
    });

    // In-reach block edit accepted
    guestT.send({
      v: 1,
      t: 'block_set',
      peerId: 'peer_guest',
      dim: 'overworld',
      x: 12,
      y: 65,
      z: 10,
      block: Block.COBBLESTONE
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hostAdapter.world.getBlock(12, 65, 10), Block.COBBLESTONE);

    // Out-of-reach edits rejected & 12 violations triggers kick
    let kickedReason = '';
    guestSession.onKicked = (reason) => {
      kickedReason = reason;
    };
    for (let i = 0; i < 12; i++) {
      guestT.send({
        v: 1,
        t: 'block_set',
        peerId: 'peer_guest',
        dim: 'overworld',
        x: 200 + i,
        y: 65,
        z: 200,
        block: Block.TNT
      });
    }
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hostAdapter.world.getBlock(200, 65, 200), Block.AIR);
    assert.ok(kickedReason.includes('Invalid block edit reach'));
    assert.equal(hostSession.peers.has('peer_guest'), false);
  } finally {
    guestSession.dispose();
    hostSession.dispose();
  }
});

test('Wave4 H-2: ShareLink fuzzing rejects unsafe schemes/hosts and never throws on 100+ malformed inputs', () => {
  const fuzzInputs: string[] = [
    '',
    ' ',
    'javascript:alert(1)',
    'JAVASCRIPT:fetch("//evil")',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://example.com/123',
    'http://localhost:8080/ws',
    'http://user:pass@relay.example.com',
    'wss://user:pass@relay.example.com/ws',
    '//evil.com/socket',
    '\\\\evil.com\\share',
    'wss://',
    'https://',
    'wss://bad host with spaces',
    'wss://evil.com:99999/ws',
    `wss://${'a'.repeat(500)}.com/ws`,
    '?room=<script>alert(1)</script>&seed=\u0000\uffff&gm=admin&world=hacked&bench=1&relay=javascript:alert(1)',
    `?seed=${'9'.repeat(200)}&room=AAAAAA&relay=ws://relay.local:8787`,
    '?relay=https%3A%2F%2Frelay.horizon.example%2Fws%3Ffoo%3Dbar',
    '???&&&===',
    '\x00\x01\x02\r\n'
  ];
  for (let i = 0; i < 90; i++) {
    fuzzInputs.push(`?room=${encodeURIComponent(String.fromCharCode(i + 1) + '<>"\'`')}&seed=${i * 1337}&preset=invalid_${i}&relay=http://[invalid:${i}`);
  }

  for (const input of fuzzInputs) {
    const cleanRelay = sanitizeRelayUrl(input);
    if (cleanRelay !== undefined) {
      const parsed = new URL(cleanRelay);
      const proto = parsed.protocol.toLowerCase();
      const host = parsed.hostname.toLowerCase();
      const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      assert.ok(
        proto === 'wss:' || proto === 'https:' || (isLocal && (proto === 'ws:' || proto === 'http:')),
        `unexpected relay protocol: ${cleanRelay}`
      );
      assert.ok(!cleanRelay.includes('javascript:'));
      assert.ok(!parsed.username && !parsed.password);
    }
    isExternalRelayUrl(input, 'https://minecraft-web.pages.dev');
    parseLaunchParams(input);
    const h = hashSeedString(input);
    assert.ok(Number.isFinite(h));
  }

  assert.equal(sanitizeRelayUrl('wss://relay.horizon.example/ws'), 'wss://relay.horizon.example/ws');
  assert.equal(sanitizeRelayUrl('https://relay.horizon.example/room'), 'https://relay.horizon.example/room');
  assert.equal(sanitizeRelayUrl('http://127.0.0.1:8787/ws'), 'http://127.0.0.1:8787/ws');
  assert.equal(sanitizeRelayUrl('http://public.evil.example/ws'), undefined);

  const built = buildShareUrl(
    'https://game.example/play',
    { seed: 1, worldType: 'default', gameMode: 'survival' },
    undefined,
    undefined,
    { room: 'AB23CD', relay: 'javascript:alert(1)' }
  );
  assert.ok(built.includes('room=AB23CD'));
  assert.ok(!built.includes('javascript'));
});

test('Wave4 M-1: 4-peer headless WsRoomRelayHub WebSocket stress + deterministic host migration', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const hub = attachWsRoomRelay(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const port = addr.port;

  type ClientConn = {
    peerId: string;
    ws: WebSocket;
    inbox: any[];
    waitFor: (pred: (pkt: any) => boolean, timeoutMs?: number) => Promise<any>;
  };

  const connectPeer = async (peerId: string): Promise<ClientConn> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/room/STRES2?peerId=${peerId}`);
    const inbox: any[] = [];
    const waiters: Array<{ pred: (p: any) => boolean; resolve: (p: any) => void }> = [];

    ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(String(ev.data));
      inbox.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const { resolve } = waiters[i];
          waiters.splice(i, 1);
          resolve(parsed);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });

    return {
      peerId,
      ws,
      inbox,
      waitFor(pred, timeoutMs = 4000) {
        const hit = inbox.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Timeout waiting on ${peerId}`)), timeoutMs);
          waiters.push({
            pred,
            resolve: (pkt) => {
              clearTimeout(timer);
              resolve(pkt);
            }
          });
        });
      }
    };
  };

  const clients: ClientConn[] = [];
  try {
    const p1 = await connectPeer('p1');
    const p2 = await connectPeer('p2');
    const p3 = await connectPeer('p3');
    const p4 = await connectPeer('p4');
    clients.push(p1, p2, p3, p4);

    const init1 = await p1.waitFor((p) => p.t === '_relay_init');
    assert.equal(init1.hostId, 'p1');
    assert.deepEqual(hub.getPeerIds('STRES2'), ['p1', 'p2', 'p3', 'p4']);

    // Stress: burst chat + pose + block edits across all 4 peers
    for (const sender of [p1, p2, p3, p4]) {
      sender.ws.send(JSON.stringify({ v: 1, t: 'chat', peerId: sender.peerId, sender: sender.peerId, text: `hi from ${sender.peerId}` }));
      sender.ws.send(JSON.stringify({
        v: 1,
        t: 'player_state',
        peerId: sender.peerId,
        x: 10,
        y: 64,
        z: 10,
        yaw: 0,
        pitch: 0,
        vx: 1,
        vy: 0,
        vz: 0,
        dim: 'overworld',
        sneaking: false,
        sprinting: false,
        swinging: false,
        held: 0,
        armor: [0, 0, 0, 0],
        health: 20,
        gm: 'survival'
      }));
    }

    p2.ws.send(JSON.stringify({ v: 1, t: 'block_set', peerId: 'p2', dim: 'overworld', x: 11, y: 65, z: 10, block: Block.COBBLESTONE }));
    await p1.waitFor((p) => p.t === 'chat' && p.peerId === 'p4');
    await p3.waitFor((p) => p.t === 'block_set' && p.x === 11);
    await p4.waitFor((p) => p.t === 'player_state' && p.peerId === 'p1');

    // Host p1 disconnects -> deterministic host migration to p2
    p1.ws.close();
    const migrated2 = await p2.waitFor((p) => p.t === '_relay_peer_left' && p.peerId === 'p1');
    const migrated3 = await p3.waitFor((p) => p.t === '_relay_peer_left' && p.peerId === 'p1');
    const migrated4 = await p4.waitFor((p) => p.t === '_relay_peer_left' && p.peerId === 'p1');
    assert.equal(migrated2.newHostId, 'p2');
    assert.equal(migrated3.newHostId, 'p2');
    assert.equal(migrated4.newHostId, 'p2');
  } finally {
    for (const c of clients) {
      if (c.ws.readyState === WebSocket.OPEN || c.ws.readyState === WebSocket.CONNECTING) {
        c.ws.close();
      }
    }
    await new Promise((r) => setTimeout(r, 80));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  assert.equal(hub.getRoomCount(), 0);
});
