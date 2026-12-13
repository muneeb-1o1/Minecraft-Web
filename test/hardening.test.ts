import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import * as THREE from 'three';

import { attachWsRoomRelay } from '../scripts/wsRoomRelay.ts';
import { GameRoom } from '../worker.js';
import { MemoryRelayHub, WebSocketRoomTransport } from '../src/multiplayer/Transport.ts';
import { parseNetPacket } from '../src/multiplayer/Protocol.ts';
import { SessionManager, WorldSyncAdapter } from '../src/multiplayer/SessionManager.ts';
import {
  buildShareUrl,
  isExternalRelayUrl,
  parseLaunchParams,
  sanitizeRelayUrl
} from '../src/config/ShareLink.ts';
import { migrateWorldState, SerializedWorldState, WorldStorage } from '../src/persistence/WorldStorage.ts';
import { Block } from '../src/world/BlockTypes.ts';
import { Chat } from '../src/gameplay/Chat.ts';
import { HUD } from '../src/ui/HUD.ts';
import { DebugScreen } from '../src/ui/DebugScreen.ts';
import { AdvancementManager } from '../src/gameplay/Advancements.ts';
import { Inventory } from '../src/gameplay/Inventory.ts';
import { SoundManager } from '../src/audio/SoundManager.ts';
import { DayNightCycle } from '../src/gameplay/DayNightCycle.ts';
import {
  clearDiagnosticEvents,
  formatDiagnosticReport,
  getDiagnosticEvents,
  recordDiagnosticEvent
} from '../src/ui/ErrorOverlay.ts';

function makeValidWorldState(seed: number, x: number = 0): SerializedWorldState {
  return migrateWorldState({
    version: 2,
    savedAt: Date.now(),
    seed,
    worldType: 'default',
    dimension: 'overworld',
    time: 4500,
    dayCount: 0,
    weather: 'clear',
    player: {
      pos: [x, 68, 0],
      yaw: 0,
      pitch: 0,
      health: 20,
      hunger: 20,
      saturation: 5,
      air: 300,
      xp: 0,
      level: 0,
      gameMode: 'survival',
      isFlying: false,
      respawnPoint: null
    },
    inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: { overworld: [], nether: [], end: [] },
    chests: {},
    furnaces: [],
    redstoneLevers: [],
    advancements: []
  });
}

function makeDummyAdapter(): WorldSyncAdapter {
  const dummyWorld: any = {
    currentDimension: 'overworld',
    exportDeltaPairs: () => [],
    applyDeltaPairs: () => {},
    getBlock: () => Block.AIR,
    setBlock: () => {},
    setBlockInDimension: () => {},
    setBlocksBatchInDimension: () => {},
    onLocalBlockEdit: null,
    onLocalBlocksBatch: null,
    fluidSimulator: { enabled: true }
  };
  return {
    world: dummyWorld,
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

function makeDomNode(tag: string = 'div') {
  const classes = new Set<string>();
  const children: any[] = [];
  const node: any = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    children,
    style: {},
    parentElement: null,
    scrollTop: 0,
    scrollHeight: 100,
    set innerHTML(_v: string) {
      throw new Error(`innerHTML must not be used on hardened DOM node <${tag}>`);
    },
    get firstChild() {
      return children[0] ?? null;
    },
    classList: {
      add: (...cls: string[]) => cls.forEach((c) => classes.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => classes.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c);
        else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c: string) => classes.has(c)
    },
    appendChild: (child: any) => {
      if (child) {
        child.parentElement = node;
        children.push(child);
      }
      return child;
    },
    removeChild: (child: any) => {
      const idx = children.indexOf(child);
      if (idx >= 0) {
        children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    },
    addEventListener: () => {}
  };
  let _text = '';
  Object.defineProperty(node, 'textContent', {
    get() {
      return _text;
    },
    set(val: string) {
      _text = String(val ?? '');
      if (_text === '') {
        children.length = 0;
      }
    }
  });
  return node;
}

function collectAllText(node: any): string {
  let out = node.textContent || '';
  for (const child of node.children || []) {
    out += collectAllText(child);
  }
  return out;
}

function collectAllTags(node: any): string[] {
  const out: string[] = [node.tagName];
  for (const child of node.children || []) {
    out.push(...collectAllTags(child));
  }
  return out;
}

test('Hardening 1: WsRoomRelayHub drops forged _relay_*, guest host-only packets, and spoofed peerId/attackerId', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  attachWsRoomRelay(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const hostWs = new WebSocketRoomTransport();
  const guestWs = new WebSocketRoomTransport();
  try {
    const hostPackets: any[] = [];
    const guestPackets: any[] = [];
    hostWs.onPacket((p) => hostPackets.push(p));
    guestWs.onPacket((p) => guestPackets.push(p));

    await hostWs.connect('K7M9P2', 'peer_host', { baseUrl, playerName: 'Host' });
    await guestWs.connect('K7M9P2', 'peer_guest', { baseUrl, playerName: 'Guest' });
    await new Promise((r) => setTimeout(r, 40));

    // Guest attempts forged packets
    guestWs.send({ v: 1, t: '_relay_peer_left', peerId: 'peer_host', newHostId: 'peer_guest' } as any);
    guestWs.send({ v: 1, t: '_relay_init', peerId: 'peer_host', hostId: 'peer_guest', peerIds: ['peer_guest'], roomCode: 'K7M9P2' } as any);
    guestWs.send({ v: 1, t: 'kick', targetPeerId: 'peer_host', reason: 'hijack', byPeerId: 'peer_guest' } as any);
    guestWs.send({ v: 1, t: 'host_migrate', newHostId: 'peer_guest', peers: [] } as any);
    guestWs.send({ v: 1, t: 'time_weather', peerId: 'peer_guest', time: 18000, dayCount: 1, weather: 'thunder' } as any);
    guestWs.send({ v: 1, t: 'chat', peerId: 'peer_host', sender: 'Host', text: 'spoofed', kind: 'chat' } as any);
    guestWs.send({ v: 1, t: 'player_damage', targetPeerId: 'peer_host', attackerId: 'peer_host', damage: 5, kx: 0, ky: 0, kz: 0 } as any);

    // Legitimate guest chat goes through
    guestWs.send({ v: 1, t: 'chat', peerId: 'peer_guest', sender: 'Guest', text: 'legit msg', kind: 'chat' });

    // Legitimate host kick goes through
    hostWs.send({ v: 1, t: 'kick', targetPeerId: 'peer_guest', reason: 'rule check', byPeerId: 'peer_host', _to: 'peer_guest' });

    await new Promise((r) => setTimeout(r, 50));

    assert.equal(hostPackets.some((p) => p.t === '_relay_peer_left'), false);
    assert.equal(hostPackets.some((p) => p.t === '_relay_init' && p.hostId === 'peer_guest'), false);
    assert.equal(hostPackets.some((p) => p.t === 'kick' || p.t === 'host_migrate' || p.t === 'time_weather'), false);
    assert.equal(hostPackets.some((p) => p.t === 'chat' && p.text === 'spoofed'), false);
    assert.equal(hostPackets.some((p) => p.t === 'player_damage'), false);
    assert.equal(hostPackets.some((p) => p.t === 'chat' && p.text === 'legit msg'), true);
    assert.equal(guestPackets.some((p) => p.t === 'kick' && p.byPeerId === 'peer_host'), true);
  } finally {
    hostWs.close();
    guestWs.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Hardening 2: Cloudflare worker.js GameRoom enforces host-only packets and anti-spoofing', async () => {
  const makeFakeSocket = (peerId: string, joinedAt: number) => {
    const sent: any[] = [];
    return {
      sent,
      deserializeAttachment: () => ({ peerId, roomCode: 'K7M9P2', joinedAt }),
      send: (raw: string) => sent.push(JSON.parse(raw))
    };
  };

  const hostSock = makeFakeSocket('peer_host', 1000);
  const guestSock = makeFakeSocket('peer_guest', 2000);
  const room = new GameRoom({ getWebSockets: () => [guestSock, hostSock] }, {});

  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: '_relay_peer_left', peerId: 'peer_host', newHostId: 'peer_guest' }));
  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'kick', targetPeerId: 'peer_host', reason: 'x', byPeerId: 'peer_guest' }));
  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'host_migrate', newHostId: 'peer_guest', peers: [] }));
  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'time_weather', peerId: 'peer_guest', time: 0, dayCount: 0, weather: 'clear' }));
  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'chat', peerId: 'peer_host', sender: 'Host', text: 'spoof' }));
  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'player_damage', targetPeerId: 'peer_host', attackerId: 'peer_host', damage: 5, kx: 0, ky: 0, kz: 0 }));

  assert.equal(hostSock.sent.length, 0, 'Worker GameRoom drops all forged/unauthorized guest packets');

  await room.webSocketMessage(guestSock, JSON.stringify({ v: 1, t: 'chat', peerId: 'peer_guest', sender: 'Guest', text: 'hello' }));
  assert.equal(hostSock.sent.length, 1);
  assert.equal(hostSock.sent[0].text, 'hello');

  await room.webSocketMessage(hostSock, JSON.stringify({ v: 1, t: 'kick', targetPeerId: 'peer_guest', reason: 'bye', byPeerId: 'peer_host', _to: 'peer_guest' }));
  assert.equal(guestSock.sent.length, 1);
  assert.equal(guestSock.sent[0].t, 'kick');
});

test('Hardening 3: SessionManager & Protocol reject spoofed kicks/migrations and clamp damage/batches', async () => {
  const clamped = parseNetPacket({
    v: 1,
    t: 'player_damage',
    targetPeerId: 'p1',
    attackerId: 'p2',
    damage: 999,
    kx: 500,
    ky: -500,
    kz: 25
  });
  assert.ok(clamped && clamped.t === 'player_damage');
  assert.equal(clamped.damage, 40);
  assert.equal(clamped.kx, 12);
  assert.equal(clamped.ky, -12);
  assert.equal(clamped.kz, 12);

  const hugeEdits = Array.from({ length: 1000 }, (_, i) => ({ x: i, y: 10, z: 0, block: Block.STONE }));
  const batch = parseNetPacket({
    v: 1,
    t: 'block_batch',
    peerId: 'p1',
    dim: 'overworld',
    edits: hugeEdits
  });
  assert.ok(batch && batch.t === 'block_batch');
  assert.equal(batch.edits.length, 512);

  const hub = new MemoryRelayHub();
  const hostT = hub.createTransport();
  const guestT = hub.createTransport();
  const hostSession = new SessionManager('peer_host');
  const guestSession = new SessionManager('peer_guest');
  const hostAdapter = makeDummyAdapter();
  const guestAdapter = makeDummyAdapter();

  try {
    await hostSession.startHost({
      roomCode: 'K7M9P2',
      playerName: 'Host',
      seed: 42,
      worldType: 'flat',
      worldName: 'Test',
      adapter: hostAdapter,
      transport: hostT
    });
    await guestSession.joinRoom({
      roomCode: 'K7M9P2',
      playerName: 'Guest',
      transport: guestT
    });
    guestSession.bindGuestWorldAdapter(guestAdapter);

    let kickedReason = '';
    guestSession.onKicked = (r) => {
      kickedReason = r;
    };

    // Spoofed in-room kick without matching host byPeerId must be ignored
    guestT._receiveFromHub({
      v: 1,
      t: 'kick',
      targetPeerId: 'peer_guest',
      reason: 'spoofed',
      byPeerId: 'peer_evil'
    });
    assert.equal(guestSession.isActive, true);
    assert.equal(kickedReason, '');

    // Live host ignores unsolicited host_migrate; guest ignores unsolicited host_migrate while host is present
    hostT._receiveFromHub({
      v: 1,
      t: 'host_migrate',
      newHostId: 'peer_guest',
      peers: []
    });
    guestT._receiveFromHub({
      v: 1,
      t: 'host_migrate',
      newHostId: 'peer_guest',
      peers: []
    });
    assert.equal(hostSession.isHost, true);
    assert.equal(guestSession.isHost, false);
    assert.equal(guestSession.hostId, 'peer_host');

    // Legitimate host kick succeeds
    assert.equal(hostSession.kickPeer('peer_guest', 'Host removed you'), true);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(kickedReason, 'Host removed you');
  } finally {
    hostSession.dispose();
    guestSession.dispose();
  }
});

test('Hardening 4: ShareLink validates ?relay= URLs and flags external relays', () => {
  assert.equal(sanitizeRelayUrl('wss://relay.example.com/ws'), 'wss://relay.example.com/ws');
  assert.equal(sanitizeRelayUrl('ws://localhost:5173/ws'), 'ws://localhost:5173/ws');
  assert.equal(sanitizeRelayUrl('ws://127.0.0.1:8787'), 'ws://127.0.0.1:8787');
  assert.equal(sanitizeRelayUrl('ws://evil.example.com/ws'), undefined);
  assert.equal(sanitizeRelayUrl('http://evil.example.com/ws'), undefined);
  assert.equal(sanitizeRelayUrl('wss://user:pass@evil.example.com/ws'), undefined);
  assert.equal(sanitizeRelayUrl('javascript:alert(1)'), undefined);

  const parsedBad = parseLaunchParams('?room=K7M9P2&relay=ws://evil.example.com/ws');
  assert.equal(parsedBad.room, 'K7M9P2');
  assert.equal(parsedBad.relay, undefined);

  const parsedGood = parseLaunchParams('?room=K7M9P2&relay=wss://relay.example.com/ws');
  assert.equal(parsedGood.relay, 'wss://relay.example.com/ws');

  assert.equal(isExternalRelayUrl('wss://relay.example.com/ws', 'https://horizon.pages.dev'), true);
  assert.equal(isExternalRelayUrl('wss://horizon.pages.dev/ws', 'https://horizon.pages.dev'), false);
  assert.equal(isExternalRelayUrl('ws://localhost:5173', 'https://horizon.pages.dev'), false);

  const built = buildShareUrl(
    'https://horizon.pages.dev/',
    { seed: 1, worldType: 'default', gameMode: 'survival' },
    'medium',
    'photoreal',
    { room: 'K7M9P2', relay: 'ws://evil.example.com' }
  );
  assert.equal(built.includes('relay='), false);
});

test('Hardening 5: WorldStorage aborts gzip bombs, validates archives, and rotates/recovers rolling backups', async () => {
  // Reject oversized compressed buffer
  await assert.rejects(
    () => WorldStorage.unpackWorldArchive(new Uint8Array(128), { maxCompressedBytes: 64 }),
    /compressed size/i
  );

  // Abort gzip bomb exceeding maxDecompressedBytes without hanging
  const bombBytes = new Uint8Array(zlib.gzipSync(Buffer.alloc(64 * 1024, 0x41)));
  await assert.rejects(
    () => WorldStorage.unpackWorldArchive(bombBytes, { maxDecompressedBytes: 4096 }),
    /decompressed size/i
  );

  // Reject malformed archive schema & bad coordinates
  const badMetaBytes = new TextEncoder().encode(
    JSON.stringify({
      format: 'mcweb',
      version: 2,
      meta: { id: 'x', name: 'bad', seed: 1, gameMode: 'godmode', worldType: 'default', lastPlayed: 1 },
      state: makeValidWorldState(1)
    })
  );
  await assert.rejects(() => WorldStorage.unpackWorldArchive(badMetaBytes), /metadata/i);

  const badPosState = makeValidWorldState(1);
  badPosState.player.pos = [0, 9999, 0];
  const badPosBytes = new TextEncoder().encode(
    JSON.stringify({
      format: 'mcweb',
      version: 2,
      meta: { id: 'x', name: 'badpos', seed: 1, gameMode: 'survival', worldType: 'default', lastPlayed: 1 },
      state: badPosState
    })
  );
  await assert.rejects(() => WorldStorage.unpackWorldArchive(badPosBytes), /coordinates/i);

  // Rolling 2-generation backup + corruption recovery using an in-memory IndexedDB mock
  const prevIdb = (globalThis as any).indexedDB;
  const storeMap = new Map<string, any>();
  (globalThis as any).indexedDB = {
    open: () => {
      const req: any = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => {},
        close: () => {},
        transaction: () => {
          const tx: any = { oncomplete: null, onerror: null, onabort: null };
          let pendingOps = 0;
          const tryComplete = () => {
            queueMicrotask(() => {
              if (pendingOps === 0) {
                tx.oncomplete?.();
              }
            });
          };
          tx.objectStore = () => ({
            get: (key: string) => {
              pendingOps++;
              const gReq: any = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                gReq.result = storeMap.has(key) ? structuredClone(storeMap.get(key)) : undefined;
                gReq.onsuccess?.();
                pendingOps--;
                tryComplete();
              });
              return gReq;
            },
            put: (val: any, key: string) => {
              pendingOps++;
              queueMicrotask(() => {
                storeMap.set(key, structuredClone(val));
                pendingOps--;
                tryComplete();
              });
            },
            delete: (key: string) => {
              pendingOps++;
              queueMicrotask(() => {
                storeMap.delete(key);
                pendingOps--;
                tryComplete();
              });
            }
          });
          tryComplete();
          return tx;
        }
      };
      queueMicrotask(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    }
  };

  try {
    const id = 'rolling_backup_test';
    await WorldStorage.saveWorld(id, makeValidWorldState(10, 10));
    await WorldStorage.saveWorld(id, makeValidWorldState(10, 20));
    await WorldStorage.saveWorld(id, makeValidWorldState(10, 30));

    assert.equal(storeMap.get(id)?.player?.pos?.[0], 30);
    assert.equal(storeMap.get(`${id}__bak1`)?.player?.pos?.[0], 20);
    assert.equal(storeMap.get(`${id}__bak2`)?.player?.pos?.[0], 10);

    // Corrupt primary slot -> loadWorld falls back to __bak1
    storeMap.set(id, { corrupted: true });
    const recovered = await WorldStorage.loadWorld(id);
    assert.ok(recovered);
    assert.equal(recovered!.player.pos[0], 20);

    // Explicit restore from slot 2
    const restored2 = await WorldStorage.restoreBackupWorld(id, 2);
    assert.ok(restored2);
    assert.equal(restored2!.player.pos[0], 10);

    await WorldStorage.deleteWorld(id);
    assert.equal(storeMap.has(id), false);
    assert.equal(storeMap.has(`${id}__bak1`), false);
    assert.equal(storeMap.has(`${id}__bak2`), false);
  } finally {
    (globalThis as any).indexedDB = prevIdb;
  }
});

test('Hardening 6: XSS player payloads render inert across Chat, HUD tab roster, DebugScreen, and Advancements', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const dayNight = new DayNightCycle(new THREE.Scene());
  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevRaf = (globalThis as any).requestAnimationFrame;

  const nodes: Record<string, any> = {};
  const ensureNode = (id: string) => {
    if (!nodes[id]) {
      nodes[id] = makeDomNode('div');
      nodes[id].id = id;
    }
    return nodes[id];
  };

  (globalThis as any).window = { setTimeout: () => 0, clearTimeout: () => {}, addEventListener: () => {}, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, screen: { width: 1280, height: 720 } };
  (globalThis as any).requestAnimationFrame = () => 0;
  (globalThis as any).document = {
    body: ensureNode('body'),
    getElementById: (id: string) => ensureNode(id),
    createElement: (tag: string) => {
      const el = makeDomNode(tag);
      if (tag === 'canvas') el.getContext = () => null;
      return el;
    },
    createTextNode: (text: string) => ({ tagName: '#TEXT', textContent: text, children: [] }),
    querySelectorAll: () => [],
    addEventListener: () => {}
  };

  try {
    const sounds = new SoundManager();
    const inv = new Inventory();
    const chat = new Chat({ controls: { unlockPointer() {}, lockPointer() {} }, sounds } as any, inv, dayNight);
    chat.addMessage(`<${payload}> hello`);
    assert.equal(collectAllTags(ensureNode('chat-messages')).includes('IMG'), false);
    assert.ok(collectAllText(ensureNode('chat-messages')).includes(payload));

    const hud = new HUD({ sounds, currentHeldItemId: 0, setHeldItem() {} } as any, inv, {} as any);
    hud.setTabListVisible(true, {
      roomCode: 'K7M9P2',
      transport: 'internet',
      isHost: false,
      localPeerId: 'me',
      paletteColors: ['#38bdf8'],
      peers: [{ peerId: 'evil', name: payload, colorIndex: 0, isHost: false, pingMs: 12, dimension: 'overworld' }]
    });
    assert.equal(collectAllTags(ensureNode('tab-player-rows')).includes('IMG'), false);
    assert.ok(collectAllText(ensureNode('tab-player-rows')).includes(payload));

    const dbg = new DebugScreen(
      { position: new THREE.Vector3(0, 64, 0), yaw: 0, perspective: 0, gameMode: 'survival' } as any,
      {
        worldToChunkCoords: () => ({ cx: 0, cz: 0, lx: 0, lz: 0 }),
        generator: { getBiome: () => payload },
        getLight: () => ({ sky: 15, block: 0 }),
        currentDimension: 'overworld',
        renderDistance: 6,
        chunks: new Map()
      } as any
    );
    dbg.isVisible = true;
    dbg.update(1000);
    assert.equal(collectAllTags(ensureNode('debug-info-left')).includes('IMG'), false);
    assert.ok(collectAllText(ensureNode('debug-info-left')).includes(payload));

    const adv = new AdvancementManager(sounds);
    adv.award('taking_inventory');
    assert.equal(collectAllTags(ensureNode('advancement-toast-container')).includes('IMG'), false);
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).requestAnimationFrame = prevRaf;
  }
});

test('Hardening 7: ErrorOverlay caps diagnostic ring buffer at 40 entries and formats reports', () => {
  clearDiagnosticEvents();
  for (let i = 0; i < 50; i++) {
    recordDiagnosticEvent('test', `Error #${i}`, `stack line ${i}`);
  }
  const events = getDiagnosticEvents();
  assert.equal(events.length, 40);
  assert.equal(events[0].message, 'Error #10');
  assert.equal(events[39].message, 'Error #49');

  const report = formatDiagnosticReport({ Build: 'hardening-test' });
  assert.ok(report.includes('Minecraft Web (Horizon Edition)'));
  assert.ok(report.includes('Build: hardening-test'));
  assert.ok(report.includes('Error #49'));
  clearDiagnosticEvents();
});
