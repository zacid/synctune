'use strict';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;

// Room state: roomId -> { videoId, state, timestamp, updatedAt, playlist, users }
const rooms = new Map();

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      videoId: null,
      state: 'paused', // 'playing' | 'paused'
      timestamp: 0,
      updatedAt: Date.now(),
      playlist: [],
      users: new Map(), // socketId -> { name, color }
      messages: [],
      leader: null,
    });
  }
  return rooms.get(roomId);
}

function getRoomUsers(room) {
  return Array.from(room.users.entries()).map(([id, u]) => ({ id, ...u }));
}

// Serve static files
app.use(express.static(path.join(__dirname, '../public')));

// Generate a new room and redirect
app.get('/new', (req, res) => {
  const roomId = uuidv4().split('-')[0]; // short ID
  res.redirect(`/room/${roomId}`);
});

// Room page
app.get('/room/:id', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/room.html'));
});

// Landing page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

const COLORS = ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F'];

io.on('connection', (socket) => {
  let currentRoomId = null;
  let userName = 'Guest';

  socket.on('join-room', ({ roomId, name }) => {
    currentRoomId = roomId;
    userName = name || `Guest${Math.floor(Math.random() * 1000)}`;

    socket.join(roomId);
    const room = getOrCreateRoom(roomId);

    // Assign color
    const color = COLORS[room.users.size % COLORS.length];
    room.users.set(socket.id, { name: userName, color });

    // Make first user the leader
    if (!room.leader) room.leader = socket.id;

    // Send current room state to joining user
    socket.emit('room-state', {
      videoId: room.videoId,
      state: room.state,
      timestamp: room.timestamp,
      playlist: room.playlist,
      users: getRoomUsers(room),
      messages: room.messages.slice(-50),
      isLeader: room.leader === socket.id,
      leaderId: room.leader,
    });

    // Notify others
    socket.to(roomId).emit('user-joined', {
      id: socket.id,
      name: userName,
      color,
      users: getRoomUsers(room),
    });

    // System message
    const sysMsg = { type: 'system', text: `${userName} joined`, ts: Date.now() };
    room.messages.push(sysMsg);
    io.to(roomId).emit('chat-message', sysMsg);
  });

  // Playback control (leader or any user depending on config)
  socket.on('playback', ({ action, timestamp, videoId }) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;

    if (action === 'play') {
      room.state = 'playing';
      room.timestamp = timestamp;
      room.updatedAt = Date.now();
    } else if (action === 'pause') {
      room.state = 'paused';
      room.timestamp = timestamp;
      room.updatedAt = Date.now();
    } else if (action === 'seek') {
      room.timestamp = timestamp;
      room.updatedAt = Date.now();
    } else if (action === 'load') {
      room.videoId = videoId;
      room.state = 'paused';
      room.timestamp = 0;
      room.updatedAt = Date.now();
    }

    // Broadcast to everyone else in room
    socket.to(currentRoomId).emit('playback', { action, timestamp, videoId, by: socket.id });
  });

  // Playlist management
  socket.on('playlist-add', ({ videoId, title, thumbnail }) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;

    const item = { videoId, title, thumbnail, addedBy: userName, id: uuidv4() };
    room.playlist.push(item);

    io.to(currentRoomId).emit('playlist-update', { playlist: room.playlist });

    // Auto-load if nothing playing
    if (!room.videoId) {
      room.videoId = videoId;
      io.to(currentRoomId).emit('playback', { action: 'load', videoId, timestamp: 0 });
    }
  });

  socket.on('playlist-remove', ({ id }) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.playlist = room.playlist.filter(i => i.id !== id);
    io.to(currentRoomId).emit('playlist-update', { playlist: room.playlist });
  });

  socket.on('playlist-play', ({ videoId }) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.videoId = videoId;
    room.state = 'paused';
    room.timestamp = 0;
    io.to(currentRoomId).emit('playback', { action: 'load', videoId, timestamp: 0 });
  });

  // Chat
  socket.on('chat-message', ({ text }) => {
    if (!currentRoomId || !text?.trim()) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;

    const user = room.users.get(socket.id);
    const msg = {
      type: 'user',
      text: text.trim().slice(0, 500),
      name: user?.name || userName,
      color: user?.color || '#fff',
      ts: Date.now(),
    };
    room.messages.push(msg);
    if (room.messages.length > 200) room.messages.shift();

    io.to(currentRoomId).emit('chat-message', msg);
  });

  // Leader transfer
  socket.on('request-leader', () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.leader = socket.id;
    io.to(currentRoomId).emit('leader-change', { leaderId: socket.id });
  });

  socket.on('disconnect', () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;

    room.users.delete(socket.id);

    // Transfer leadership
    if (room.leader === socket.id) {
      const nextUser = room.users.keys().next().value;
      room.leader = nextUser || null;
      if (room.leader) {
        io.to(currentRoomId).emit('leader-change', { leaderId: room.leader });
      }
    }

    const sysMsg = { type: 'system', text: `${userName} left`, ts: Date.now() };
    room.messages.push(sysMsg);
    io.to(currentRoomId).emit('chat-message', sysMsg);
    io.to(currentRoomId).emit('user-left', { id: socket.id, users: getRoomUsers(room) });

    // Clean up empty rooms after 1hr
    if (room.users.size === 0) {
      setTimeout(() => {
        if (rooms.get(currentRoomId)?.users.size === 0) {
          rooms.delete(currentRoomId);
        }
      }, 60 * 60 * 1000);
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n🎵 SyncTune running at http://localhost:${PORT}\n`);
});
