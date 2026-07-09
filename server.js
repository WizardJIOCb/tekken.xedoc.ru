import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 5173);
const isProduction = process.env.NODE_ENV === 'production';
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(rootDir, 'dist');
const rooms = new Map();
let vite = null;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function makeRoomName() {
  return `ARENA-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function publicRooms() {
  return [...rooms.values()].map((room) => ({
    id: room.id,
    name: room.name,
    status: room.guest ? 'fighting' : 'waiting',
    players: room.guest ? 2 : 1,
    createdAt: room.createdAt,
  }));
}

function send(ws, type, payload = {}) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify({ type, ...payload }));
  }
}

function broadcastLobby(wss) {
  const battles = publicRooms();
  for (const client of wss.clients) {
    send(client, 'lobby', { battles });
  }
}

function closeRoom(wss, room, reason) {
  if (!room) return;
  rooms.delete(room.id);
  send(room.host, 'roomClosed', { reason });
  send(room.guest, 'roomClosed', { reason });
  broadcastLobby(wss);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const requested = path.join(distDir, safePath);
  const filePath = fs.existsSync(requested) && fs.statSync(requested).isFile()
    ? requested
    : path.join(distDir, 'index.html');

  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  sendFile(res, filePath);
}

if (!isProduction) {
  const { createServer: createViteServer } = await import('vite');
  vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
}

const server = http.createServer((req, res) => {
  if (vite) {
    vite.middlewares(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
    return;
  }

  serveStatic(req, res);
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.roomId = null;
  ws.role = null;
  send(ws, 'hello', { battles: publicRooms() });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(ws, 'errorMessage', { message: 'Bad message' });
      return;
    }

    if (msg.type === 'list') {
      send(ws, 'lobby', { battles: publicRooms() });
      return;
    }

    if (msg.type === 'leave') {
      const room = rooms.get(ws.roomId);
      if (!room) return;

      if (ws === room.host) {
        rooms.delete(room.id);
        send(room.guest, 'roomClosed', { reason: 'Host left the battle' });
      } else if (ws === room.guest) {
        room.guest = null;
        send(room.host, 'guestLeft');
      }

      ws.roomId = null;
      ws.role = null;
      broadcastLobby(wss);
      return;
    }

    if (msg.type === 'create') {
      if (ws.roomId) closeRoom(wss, rooms.get(ws.roomId), 'Room recreated');
      const id = Math.random().toString(36).slice(2, 10);
      const room = {
        id,
        name: msg.name || makeRoomName(),
        host: ws,
        guest: null,
        createdAt: Date.now(),
      };
      rooms.set(id, room);
      ws.roomId = id;
      ws.role = 'host';
      send(ws, 'created', { room: publicRooms().find((item) => item.id === id) });
      broadcastLobby(wss);
      return;
    }

    if (msg.type === 'join') {
      const room = rooms.get(msg.id);
      if (!room) {
        send(ws, 'errorMessage', { message: 'Battle not found' });
        return;
      }
      if (room.guest && room.guest !== ws) {
        send(ws, 'errorMessage', { message: 'Battle is already full' });
        return;
      }
      room.guest = ws;
      ws.roomId = room.id;
      ws.role = 'guest';
      send(ws, 'joined', { room: publicRooms().find((item) => item.id === room.id) });
      send(room.host, 'guestJoined', { roomId: room.id });
      broadcastLobby(wss);
      return;
    }

    const room = rooms.get(ws.roomId);
    if (!room) return;

    if (msg.type === 'input' && ws === room.guest) {
      send(room.host, 'remoteInput', { keys: msg.keys || {} });
    }

    if (msg.type === 'snapshot' && ws === room.host) {
      send(room.guest, 'snapshot', { snapshot: msg.snapshot });
    }

    if (msg.type === 'rematch' && (ws === room.host || ws === room.guest)) {
      send(room.host, 'rematch');
      send(room.guest, 'rematch');
    }
  });

  ws.on('close', () => {
    const room = rooms.get(ws.roomId);
    if (!room) return;

    if (ws === room.host) {
      closeRoom(wss, room, 'Host disconnected');
      return;
    }

    if (ws === room.guest) {
      room.guest = null;
      ws.roomId = null;
      ws.role = null;
      send(room.host, 'guestLeft');
      broadcastLobby(wss);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const mode = isProduction ? 'production' : 'development';
  console.log(`Arena Breaker is running in ${mode} at http://localhost:${PORT}`);
});
