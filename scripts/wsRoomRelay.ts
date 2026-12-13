import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_ROOM_PLAYERS = 8;
const MAX_FRAME_BYTES = 1024 * 1024; // 1 MB max control/snapshot message
const ROOM_CODE_ALPHABET = new Set('ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.split(''));
const HOST_ONLY_PACKET_TYPES = new Set([
  'kick',
  'welcome',
  'world_snapshot',
  'host_migrate',
  'time_weather',
  'mob_snapshot',
  'peer_join'
]);

function normalizeRoomCode(raw: string): string | null {
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.length !== 6) return null;
  for (let i = 0; i < cleaned.length; i++) {
    if (!ROOM_CODE_ALPHABET.has(cleaned[i])) return null;
  }
  return cleaned;
}

export function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payload]);
}

interface RelayClient {
  peerId: string;
  socket: Duplex;
  roomCode: string;
  closed: boolean;
  buffer: Buffer;
  fragChunks: Buffer[];
  fragOpcode: number;
  windowStartMs: number;
  windowCount: number;
}

export class WsRoomRelayHub {
  private rooms: Map<string, RelayClient[]> = new Map();

  public getRoomCount(): number {
    return this.rooms.size;
  }

  public getPeerIds(roomCode: string): string[] {
    const code = normalizeRoomCode(roomCode) || roomCode;
    return (this.rooms.get(code) || []).map((c) => c.peerId);
  }

  public handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const rawUrl = req.url || '/';
    let url: URL;
    try {
      url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return false;
    }

    const match = /^\/api\/room\/([A-Za-z0-9-]+)\/?$/.exec(url.pathname);
    if (!match) return false;

    const keyHeader = req.headers['sec-websocket-key'];
    if (typeof keyHeader !== 'string' || !keyHeader) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return true;
    }

    const roomCode = normalizeRoomCode(match[1]);
    if (!roomCode) {
      socket.write('HTTP/1.1 400 Invalid Room Code\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return true;
    }

    const accept = crypto
      .createHash('sha1')
      .update(keyHeader + WS_MAGIC_GUID)
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const peerIdParam = (url.searchParams.get('peerId') || '').trim().slice(0, 48);
    const peerId = peerIdParam || `p_${crypto.randomBytes(4).toString('hex')}`;

    const client: RelayClient = {
      peerId,
      socket,
      roomCode,
      closed: false,
      buffer: head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
      fragChunks: [],
      fragOpcode: 0,
      windowStartMs: Date.now(),
      windowCount: 0
    };

    let roster = this.rooms.get(roomCode);
    if (!roster) {
      roster = [];
      this.rooms.set(roomCode, roster);
    }

    if (roster.length >= MAX_ROOM_PLAYERS) {
      this.sendJson(client, {
        v: 1,
        t: 'kick',
        targetPeerId: peerId,
        reason: `Room is full (max ${MAX_ROOM_PLAYERS} players)`,
        byPeerId: '_relay'
      });
      this.closeClient(client, 4008, 'Room full');
      return true;
    }

    // Replace duplicate peerId on reconnect cleanly
    const existingIdx = roster.findIndex((c) => c.peerId === peerId);
    if (existingIdx !== -1) {
      const old = roster.splice(existingIdx, 1)[0];
      this.closeClient(old, 1000, 'Replaced by reconnect');
    }

    roster.push(client);
    const hostId = roster[0].peerId;
    const peerIds = roster.map((c) => c.peerId);

    this.sendJson(client, {
      v: 1,
      t: '_relay_init',
      peerId,
      hostId,
      peerIds,
      roomCode
    });

    for (const other of roster) {
      if (other.peerId === peerId) continue;
      this.sendJson(other, { v: 1, t: '_relay_peer_joined', peerId });
    }

    socket.on('data', (chunk: Buffer) => {
      if (client.closed) return;
      client.buffer = client.buffer.length > 0 ? Buffer.concat([client.buffer, chunk]) : chunk;
      this.drainFrames(client);
    });

    const onDisconnect = () => {
      this.removeClient(client);
    };
    socket.on('close', onDisconnect);
    socket.on('error', onDisconnect);

    if (client.buffer.length > 0) {
      this.drainFrames(client);
    }
    return true;
  }

  private drainFrames(client: RelayClient) {
    while (!client.closed && client.buffer.length >= 2) {
      const b0 = client.buffer[0];
      const b1 = client.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        const hi = client.buffer.readUInt32BE(2);
        const lo = client.buffer.readUInt32BE(6);
        if (hi !== 0 || lo > MAX_FRAME_BYTES) {
          this.closeClient(client, 1009, 'Frame too large');
          return;
        }
        payloadLen = lo;
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.closeClient(client, 1009, 'Frame too large');
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const frameEnd = offset + maskBytes + payloadLen;
      if (client.buffer.length < frameEnd) return;

      let payload = client.buffer.subarray(offset + maskBytes, frameEnd);
      if (masked) {
        const mask = client.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }
      client.buffer = client.buffer.subarray(frameEnd);

      // Control frames (can appear even mid-fragmentation per RFC 6455)
      if (opcode === 0x8) {
        this.closeClient(client, 1000, 'Client closed');
        this.removeClient(client);
        return;
      }
      if (opcode === 0x9) {
        this.writeFrame(client, 0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x0) {
        client.fragChunks.push(payload);
        const total = client.fragChunks.reduce((acc, b) => acc + b.length, 0);
        if (total > MAX_FRAME_BYTES) {
          this.closeClient(client, 1009, 'Message too large');
          return;
        }
        if (fin && client.fragOpcode === 0x1) {
          const full = Buffer.concat(client.fragChunks);
          client.fragChunks = [];
          client.fragOpcode = 0;
          this.handleTextPayload(client, full.toString('utf8'));
        }
        continue;
      }

      if (opcode === 0x1) {
        if (!fin) {
          client.fragOpcode = 0x1;
          client.fragChunks = [payload];
          continue;
        }
        this.handleTextPayload(client, payload.toString('utf8'));
      }
    }
  }

  private handleTextPayload(sender: RelayClient, text: string) {
    const now = Date.now();
    if (now - sender.windowStartMs > 1000) {
      sender.windowStartMs = now;
      sender.windowCount = 0;
    }
    sender.windowCount++;
    if (sender.windowCount > 160) {
      return; // Soft rate cap without disconnecting bursts
    }

    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || typeof parsed.t !== 'string') {
      return;
    }
    if (parsed.t.startsWith('_relay_')) {
      return;
    }

    const roster = this.rooms.get(sender.roomCode);
    if (!roster) return;
    const hostId = roster[0]?.peerId || '';

    if (HOST_ONLY_PACKET_TYPES.has(parsed.t) && sender.peerId !== hostId) {
      return;
    }
    if (parsed.t === 'welcome' && parsed.hostId !== sender.peerId) {
      return;
    }
    if (parsed.t === 'world_snapshot' && parsed.hostId !== sender.peerId) {
      return;
    }
    if (parsed.t === 'kick' && typeof parsed.byPeerId === 'string' && parsed.byPeerId !== sender.peerId) {
      return;
    }
    if (parsed.t === 'peer_leave') {
      if (sender.peerId !== hostId && parsed.peerId !== sender.peerId) return;
    } else if (parsed.t === 'player_damage') {
      if (parsed.attackerId !== sender.peerId) return;
    } else if (parsed.t !== 'welcome' && 'peerId' in parsed && parsed.peerId !== sender.peerId) {
      return;
    }

    const to = typeof parsed._to === 'string' ? parsed._to : null;
    const outFrame = encodeWsFrame(0x1, Buffer.from(text, 'utf8'));

    for (const peer of roster) {
      if (peer.peerId === sender.peerId || peer.closed) continue;
      if (to && peer.peerId !== to) continue;
      try {
        peer.socket.write(outFrame);
      } catch {
        // ignore write failure; close listener cleans up
      }
    }
  }

  private sendJson(client: RelayClient, payload: unknown) {
    this.writeFrame(client, 0x1, Buffer.from(JSON.stringify(payload), 'utf8'));
  }

  private writeFrame(client: RelayClient, opcode: number, payload: Buffer) {
    if (client.closed || client.socket.destroyed) return;
    try {
      client.socket.write(encodeWsFrame(opcode, payload));
    } catch {
      // ignore
    }
  }

  private closeClient(client: RelayClient, code: number, reason: string) {
    if (client.closed) return;
    client.closed = true;
    try {
      const reasonBuf = Buffer.from(reason.slice(0, 120), 'utf8');
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      client.socket.write(encodeWsFrame(0x8, payload));
      client.socket.end();
    } catch {
      client.socket.destroy();
    }
  }

  private removeClient(client: RelayClient) {
    client.closed = true;
    const roster = this.rooms.get(client.roomCode);
    if (!roster) return;
    const idx = roster.indexOf(client);
    if (idx === -1) return;
    roster.splice(idx, 1);

    if (roster.length === 0) {
      this.rooms.delete(client.roomCode);
      return;
    }

    const newHostId = roster[0].peerId;
    for (const peer of roster) {
      this.sendJson(peer, {
        v: 1,
        t: '_relay_peer_left',
        peerId: client.peerId,
        newHostId
      });
    }
  }
}

export function attachWsRoomRelay(server: {
  on?: (event: string, listener: (...args: any[]) => void) => unknown;
}): WsRoomRelayHub {
  const hub = new WsRoomRelayHub();
  server?.on?.('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const rawUrl = req.url || '';
    if (rawUrl.startsWith('/api/room/')) {
      hub.handleUpgrade(req, socket, head);
    }
  });
  return hub;
}
