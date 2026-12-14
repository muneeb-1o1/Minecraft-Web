const MAX_ROOM_PLAYERS = 8;
const ROOM_CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const HOST_ONLY_PACKET_TYPES = new Set([
  'kick',
  'welcome',
  'world_snapshot',
  'host_migrate',
  'time_weather',
  'mob_snapshot',
  'peer_join'
]);

export class GameRoom {
  constructor(state, env) {
    this.ctx = state;
    this.env = env;
    this.rateState = new WeakMap();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const match = /^\/api\/room\/([A-Za-z0-9-]+)\/?$/.exec(url.pathname);
    const roomCode = match ? match[1].toUpperCase() : '';
    if (!ROOM_CODE_REGEX.test(roomCode)) {
      return new Response('Invalid room code', { status: 400 });
    }

    const existing = this.ctx.getWebSockets();
    const peerId = (url.searchParams.get('peerId') || '').trim().slice(0, 48) || crypto.randomUUID().slice(0, 12);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (existing.length >= MAX_ROOM_PLAYERS) {
      server.accept();
      server.send(
        JSON.stringify({
          v: 1,
          t: 'kick',
          targetPeerId: peerId,
          reason: `Room is full (max ${MAX_ROOM_PLAYERS} players)`,
          byPeerId: '_relay'
        })
      );
      server.close(4008, 'Room is full');
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, [peerId]);
    server.serializeAttachment({ peerId, roomCode, joinedAt: Date.now() });

    const roster = this.ctx
      .getWebSockets()
      .map((ws) => ws.deserializeAttachment() || { peerId: '', joinedAt: 0 })
      .filter((a) => Boolean(a.peerId))
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));

    const hostId = roster[0]?.peerId || peerId;
    const peerIds = roster.map((r) => r.peerId);

    server.send(
      JSON.stringify({
        v: 1,
        t: '_relay_init',
        peerId,
        hostId,
        peerIds,
        roomCode
      })
    );

    const joinNotice = JSON.stringify({ v: 1, t: '_relay_peer_joined', peerId });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === server) continue;
      try {
        ws.send(joinNotice);
      } catch {
        // ignore closed sockets
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > 1024 * 1024) return;
    const meta = ws.deserializeAttachment();
    if (!meta?.peerId) return;

    const now = Date.now();
    let bucket = this.rateState.get(ws);
    if (!bucket || now - bucket.start > 1000) {
      bucket = { start: now, count: 0 };
      this.rateState.set(ws, bucket);
    }
    bucket.count++;
    if (bucket.count > 160) return;

    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || typeof parsed.t !== 'string') return;
    if (parsed.t.startsWith('_relay_')) return;

    const senderPeerId = meta.peerId;
    const roster = this.ctx
      .getWebSockets()
      .map((s) => s.deserializeAttachment() || { peerId: '', joinedAt: 0 })
      .filter((a) => Boolean(a.peerId))
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    const hostId = roster[0]?.peerId || '';

    if (HOST_ONLY_PACKET_TYPES.has(parsed.t) && senderPeerId !== hostId) return;
    if (parsed.t === 'welcome' && parsed.hostId !== senderPeerId) return;
    if (parsed.t === 'world_snapshot' && parsed.hostId !== senderPeerId) return;
    if (parsed.t === 'kick' && typeof parsed.byPeerId === 'string' && parsed.byPeerId !== senderPeerId) return;
    if (parsed.t === 'peer_leave') {
      if (senderPeerId !== hostId && parsed.peerId !== senderPeerId) return;
    } else if (parsed.t === 'player_damage') {
      if (parsed.attackerId !== senderPeerId) return;
    } else if (parsed.t !== 'welcome' && 'peerId' in parsed && parsed.peerId !== senderPeerId) {
      return;
    }

    const to = typeof parsed._to === 'string' ? parsed._to : null;
    for (const peerWs of this.ctx.getWebSockets()) {
      if (peerWs === ws) continue;
      if (to) {
        const peerMeta = peerWs.deserializeAttachment();
        if (!peerMeta || peerMeta.peerId !== to) continue;
      }
      try {
        peerWs.send(message);
      } catch {
        // ignore
      }
    }
  }

  async webSocketClose(ws) {
    this.notifyLeave(ws);
  }

  async webSocketError(ws) {
    this.notifyLeave(ws);
  }

  notifyLeave(ws) {
    const meta = ws.deserializeAttachment();
    const leftId = meta?.peerId;
    if (!leftId) return;

    const remaining = this.ctx
      .getWebSockets()
      .filter((s) => s !== ws)
      .map((s) => ({ ws: s, meta: s.deserializeAttachment() || { peerId: '', joinedAt: 0 } }))
      .filter((entry) => Boolean(entry.meta.peerId))
      .sort((a, b) => (a.meta.joinedAt || 0) - (b.meta.joinedAt || 0));

    if (remaining.length === 0) return;
    const newHostId = remaining[0].meta.peerId;
    const msg = JSON.stringify({
      v: 1,
      t: '_relay_peer_left',
      peerId: leftId,
      newHostId
    });
    for (const entry of remaining) {
      try {
        entry.ws.send(msg);
      } catch {
        // ignore
      }
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // WebSocket Co-op Room Relay (/api/room/:code)
    const roomMatch = /^\/api\/room\/([A-Za-z0-9-]+)\/?$/.exec(url.pathname);
    if (roomMatch) {
      if (!env.GAME_ROOMS) {
        return new Response('Co-op WebSocket relay binding missing', { status: 503 });
      }
      const code = roomMatch[1].toUpperCase();
      if (!ROOM_CODE_REGEX.test(code)) {
        return new Response('Invalid room code', { status: 400 });
      }
      const id = env.GAME_ROOMS.idFromName(code);
      const stub = env.GAME_ROOMS.get(id);
      return stub.fetch(request);
    }

    // Serve clean SVG icon directly on /favicon.ico probes to prevent 404 console errors
    if (url.pathname === '/favicon.ico') {
      const iconReq = new Request(new URL('/icon.svg', url.origin), request);
      const iconRes = await env.ASSETS.fetch(iconReq);
      if (iconRes.ok) {
        const headers = new Headers(iconRes.headers);
        headers.set('Content-Type', 'image/svg+xml');
        headers.set('Cache-Control', 'public, max-age=86400');
        return new Response(iconRes.body, { status: 200, headers });
      }
      return new Response(null, { status: 204 });
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/')) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (url.pathname === '/sw.js' || url.pathname === '/' || url.pathname.endsWith('.html')) {
      headers.set('Cache-Control', 'no-cache');
    } else if (url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg') {
      headers.set('Cache-Control', 'public, max-age=86400');
    }

    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
};
