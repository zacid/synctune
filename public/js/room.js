'use strict';

// ─── State ───────────────────────────────────────────────────────────────────
const roomId = location.pathname.split('/room/')[1];
let userName = new URLSearchParams(location.search).get('name')
  || localStorage.getItem('synctune-name')
  || '';
let player = null;
let isPlayerReady = false;
let isLeader = false;
let isRemoteAction = false;
let remoteActionTimeout = null;
let progressInterval = null;
let currentVideoId = null;
let activeTab = 'playlist';
let unreadCount = 0;
let isDraggingProgress = false;
let socket;

// ─── Name prompt ─────────────────────────────────────────────────────────────
if (!userName) {
  document.getElementById('nameModal').classList.remove('hidden');
  const modalInput = document.getElementById('modalNameInput');
  modalInput.focus();

  document.getElementById('modalJoinBtn').addEventListener('click', () => {
    const name = modalInput.value.trim();
    if (!name) return;
    userName = name;
    localStorage.setItem('synctune-name', name);
    document.getElementById('nameModal').classList.add('hidden');
    initRoom();
  });

  modalInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('modalJoinBtn').click();
  });
} else {
  initRoom();
}

// ─── Socket.io ───────────────────────────────────────────────────────────────
function initRoom() {
  document.getElementById('roomIdLabel').textContent = `Room: ${roomId}`;
  document.title = `SyncTune — ${roomId}`;

  socket = io();

  socket.on('connect', () => {
    socket.emit('join-room', { roomId, name: userName });
  });

  socket.on('room-state', (state) => {
    isLeader = state.isLeader;
    updateLeaderUI();
    renderUsers(state.users);
    renderPlaylist(state.playlist);

    // Restore chat history
    state.messages?.forEach(addChatMessage);

    // Load video if one is already playing
    if (state.videoId) {
      loadVideo(state.videoId, state.timestamp, state.state === 'playing');
    }
  });

  socket.on('playback', ({ action, timestamp, videoId, by }) => {
    if (by === socket.id) return; // ignore echoes
    applyRemotePlayback({ action, timestamp, videoId });
  });

  socket.on('playlist-update', ({ playlist }) => {
    renderPlaylist(playlist);
  });

  socket.on('chat-message', (msg) => {
    addChatMessage(msg);
    if (activeTab !== 'chat') {
      unreadCount++;
      updateUnreadBadge();
    }
  });

  socket.on('user-joined', ({ users }) => renderUsers(users));
  socket.on('user-left', ({ users }) => renderUsers(users));

  socket.on('leader-change', ({ leaderId }) => {
    isLeader = leaderId === socket.id;
    updateLeaderUI();
  });
}

// ─── YouTube Player ───────────────────────────────────────────────────────────
function initPlayer(videoId, startSeconds = 0, autoplay = false) {
  document.getElementById('playerPlaceholder').classList.add('hidden');

  if (player) {
    player.loadVideoById({ videoId, startSeconds });
    if (!autoplay) setTimeout(() => player.pauseVideo(), 500);
    return;
  }

  const ytReady = () => {
    player = new YT.Player('ytPlayer', {
      videoId,
      playerVars: {
        autoplay: autoplay ? 1 : 0,
        controls: 0,
        disablekb: 1,
        iv_load_policy: 3,
        modestbranding: 1,
        rel: 0,
        start: Math.floor(startSeconds),
      },
      events: {
        onReady: onPlayerReady,
        onStateChange: onPlayerStateChange,
      }
    });
  };

  if (window.YT?.Player) {
    ytReady();
  } else {
    window.YT_READY_CALLBACKS.push(ytReady);
  }
}

function onPlayerReady(e) {
  isPlayerReady = true;
  e.target.setVolume(parseInt(document.getElementById('volumeSlider').value));
  startProgressTimer();
}

function onPlayerStateChange(e) {
  if (!isPlayerReady || isRemoteAction) return;

  const ts = player.getCurrentTime();

  if (e.data === YT.PlayerState.PLAYING) {
    // Update now playing title
    try {
      const title = player.getVideoData()?.title;
      if (title) document.getElementById('nowPlayingTitle').textContent = title;
    } catch {}

    document.getElementById('iconPlay').classList.add('hidden');
    document.getElementById('iconPause').classList.remove('hidden');

    socket.emit('playback', { action: 'play', timestamp: ts });

  } else if (e.data === YT.PlayerState.PAUSED) {
    document.getElementById('iconPlay').classList.remove('hidden');
    document.getElementById('iconPause').classList.add('hidden');

    socket.emit('playback', { action: 'pause', timestamp: ts });

  } else if (e.data === YT.PlayerState.ENDED) {
    socket.emit('playback', { action: 'pause', timestamp: ts });
  }
}

function applyRemotePlayback({ action, timestamp, videoId }) {
  // Use longer suppress for 'load' so the friend's newly loaded player doesn't
  // emit PAUSED when it becomes ready (which would broadcast pause to the leader).
  const suppressMs = action === 'load' ? 2500 : 600;
  setRemoteFlag(suppressMs);

  if (action === 'load') {
    loadVideo(videoId, timestamp || 0, false);
    return;
  }

  if (!isPlayerReady) return;

  if (action === 'play') {
    player.seekTo(timestamp, true);
    player.playVideo();
    document.getElementById('iconPlay').classList.add('hidden');
    document.getElementById('iconPause').classList.remove('hidden');
  } else if (action === 'pause') {
    player.seekTo(timestamp, true);
    player.pauseVideo();
    document.getElementById('iconPlay').classList.remove('hidden');
    document.getElementById('iconPause').classList.add('hidden');
  } else if (action === 'seek') {
    player.seekTo(timestamp, true);
  }
}

function loadVideo(videoId, startSeconds = 0, autoplay = false) {
  currentVideoId = videoId;
  initPlayer(videoId, startSeconds, autoplay);
}

function setRemoteFlag(durationMs = 600) {
  isRemoteAction = true;
  clearTimeout(remoteActionTimeout);
  remoteActionTimeout = setTimeout(() => { isRemoteAction = false; }, durationMs);
}

// ─── Progress Bar ─────────────────────────────────────────────────────────────
function startProgressTimer() {
  clearInterval(progressInterval);
  progressInterval = setInterval(() => {
    if (!isPlayerReady || isDraggingProgress) return;
    try {
      const current = player.getCurrentTime();
      const duration = player.getDuration();
      if (!duration) return;

      const pct = (current / duration) * 100;
      document.getElementById('progressFill').style.width = pct + '%';
      document.getElementById('progressThumb').style.left = pct + '%';
      document.getElementById('timeElapsed').textContent = formatTime(current);
      document.getElementById('timeDuration').textContent = formatTime(duration);
    } catch {}
  }, 300);
}

function formatTime(s) {
  s = Math.floor(s);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

// Progress drag/click
const progressTrack = document.getElementById('progressTrack');

progressTrack.addEventListener('mousedown', (e) => {
  isDraggingProgress = true;
  seekFromEvent(e);
});

document.addEventListener('mousemove', (e) => {
  if (!isDraggingProgress) return;
  seekFromEvent(e);
});

document.addEventListener('mouseup', (e) => {
  if (!isDraggingProgress) return;
  isDraggingProgress = false;
  seekFromEvent(e, true);
});

function seekFromEvent(e, emit = false) {
  if (!isPlayerReady) return;
  const rect = progressTrack.getBoundingClientRect();
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const duration = player.getDuration();
  if (!duration) return;

  const ts = pct * duration;
  document.getElementById('progressFill').style.width = (pct * 100) + '%';
  document.getElementById('progressThumb').style.left = (pct * 100) + '%';
  document.getElementById('timeElapsed').textContent = formatTime(ts);

  if (emit) {
    player.seekTo(ts, true);
    socket.emit('playback', { action: 'seek', timestamp: ts });
  }
}

// ─── Controls ─────────────────────────────────────────────────────────────────
document.getElementById('btnPlayPause').addEventListener('click', () => {
  if (!isPlayerReady) return;
  const state = player.getPlayerState();
  if (state === YT.PlayerState.PLAYING) {
    player.pauseVideo();
  } else {
    player.playVideo();
  }
});

document.getElementById('btnRewind').addEventListener('click', () => {
  if (!isPlayerReady) return;
  const ts = Math.max(0, player.getCurrentTime() - 10);
  player.seekTo(ts, true);
  socket.emit('playback', { action: 'seek', timestamp: ts });
});

document.getElementById('btnForward').addEventListener('click', () => {
  if (!isPlayerReady) return;
  const ts = player.getCurrentTime() + 10;
  player.seekTo(ts, true);
  socket.emit('playback', { action: 'seek', timestamp: ts });
});

document.getElementById('volumeSlider').addEventListener('input', (e) => {
  if (isPlayerReady) player.setVolume(parseInt(e.target.value));
});

document.getElementById('btnLeader').addEventListener('click', () => {
  socket.emit('request-leader');
  showToast('You are now the leader');
});

// ─── Add Video ────────────────────────────────────────────────────────────────
document.getElementById('btnAddVideo').addEventListener('click', addVideoFromInput);
document.getElementById('videoUrlInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addVideoFromInput();
});

function addVideoFromInput() {
  const val = document.getElementById('videoUrlInput').value.trim();
  if (!val) return;

  const videoId = extractVideoId(val);
  if (!videoId) {
    showToast('Could not extract video ID from URL');
    return;
  }

  // Fetch title via YouTube oEmbed
  fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`)
    .then(r => r.json())
    .then(data => {
      socket.emit('playlist-add', {
        videoId,
        title: data.title || videoId,
        thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      });
    })
    .catch(() => {
      socket.emit('playlist-add', {
        videoId,
        title: videoId,
        thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      });
    });

  document.getElementById('videoUrlInput').value = '';
}

function extractVideoId(url) {
  // Standard youtube.com/watch?v=
  const watchMatch = url.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch) return watchMatch[1];

  // youtu.be/
  const shortMatch = url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (shortMatch) return shortMatch[1];

  // youtube.com/embed/
  const embedMatch = url.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/);
  if (embedMatch) return embedMatch[1];

  // Raw 11-char ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(url)) return url;

  return null;
}

// ─── Playlist render ──────────────────────────────────────────────────────────
function renderPlaylist(playlist) {
  const el = document.getElementById('playlistList');

  if (!playlist.length) {
    el.innerHTML = '<div class="empty-state">No videos yet. Add one above!</div>';
    return;
  }

  el.innerHTML = '';
  playlist.forEach(item => {
    const div = document.createElement('div');
    div.className = 'playlist-item' + (item.videoId === currentVideoId ? ' active' : '');
    div.innerHTML = `
      <img class="playlist-thumb" src="${item.thumbnail}" alt="" loading="lazy" />
      <div class="playlist-item-info">
        <div class="playlist-item-title">${escapeHtml(item.title)}</div>
        <div class="playlist-item-meta">Added by ${escapeHtml(item.addedBy)}</div>
      </div>
      <button class="playlist-remove" data-id="${item.id}" title="Remove">✕</button>
    `;
    div.addEventListener('click', (e) => {
      if (e.target.classList.contains('playlist-remove')) {
        socket.emit('playlist-remove', { id: e.target.dataset.id });
      } else {
        socket.emit('playlist-play', { videoId: item.videoId });
      }
    });
    el.appendChild(div);
  });
}

// ─── Users ────────────────────────────────────────────────────────────────────
function renderUsers(users) {
  const bar = document.getElementById('usersBar');
  bar.innerHTML = '';
  users.slice(0, 6).forEach(u => {
    const av = document.createElement('div');
    av.className = 'user-avatar';
    av.style.background = u.color;
    av.style.color = isLight(u.color) ? '#000' : '#fff';
    av.textContent = u.name.charAt(0).toUpperCase();
    av.title = u.name;
    bar.appendChild(av);
  });
  if (users.length > 6) {
    const more = document.createElement('div');
    more.className = 'user-avatar';
    more.style.background = 'var(--surface2)';
    more.style.color = 'var(--text2)';
    more.textContent = `+${users.length - 6}`;
    bar.appendChild(more);
  }
}

function isLight(hex) {
  const r = parseInt(hex.slice(1,3),16);
  const g = parseInt(hex.slice(3,5),16);
  const b = parseInt(hex.slice(5,7),16);
  return (r*299 + g*587 + b*114) / 1000 > 128;
}

// ─── Chat ─────────────────────────────────────────────────────────────────────
function addChatMessage(msg) {
  const el = document.getElementById('chatMessages');

  const div = document.createElement('div');
  if (msg.type === 'system') {
    div.className = 'chat-msg-system';
    div.textContent = msg.text;
  } else {
    div.className = 'chat-msg';
    div.innerHTML = `
      <div class="chat-msg-header">
        <span class="chat-msg-name" style="color:${msg.color}">${escapeHtml(msg.name)}</span>
        <span class="chat-msg-time">${formatChatTime(msg.ts)}</span>
      </div>
      <div class="chat-msg-text">${escapeHtml(msg.text)}</div>
    `;
  }

  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
}

document.getElementById('btnSendChat').addEventListener('click', sendChat);
document.getElementById('chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
});

function sendChat() {
  const input = document.getElementById('chatInput');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('chat-message', { text });
  input.value = '';
}

function formatChatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ─── Tabs ─────────────────────────────────────────────────────────────────────
document.getElementById('tabPlaylist').addEventListener('click', () => switchTab('playlist'));
document.getElementById('tabChat').addEventListener('click', () => switchTab('chat'));

function switchTab(tab) {
  activeTab = tab;
  document.getElementById('tabPlaylist').classList.toggle('active', tab === 'playlist');
  document.getElementById('tabChat').classList.toggle('active', tab === 'chat');
  document.getElementById('panelPlaylist').classList.toggle('hidden', tab !== 'playlist');
  document.getElementById('panelChat').classList.toggle('hidden', tab !== 'chat');

  if (tab === 'chat') {
    unreadCount = 0;
    updateUnreadBadge();
    document.getElementById('chatMessages').scrollTop = document.getElementById('chatMessages').scrollHeight;
  }
}

function updateUnreadBadge() {
  const badge = document.getElementById('unreadBadge');
  if (unreadCount > 0) {
    badge.textContent = unreadCount;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

// ─── Copy link ────────────────────────────────────────────────────────────────
document.getElementById('copyLinkBtn').addEventListener('click', () => {
  navigator.clipboard.writeText(location.href).then(() => showToast('Link copied!'));
});

// ─── Leader UI ────────────────────────────────────────────────────────────────
function updateLeaderUI() {
  document.getElementById('leaderBadge').classList.toggle('hidden', !isLeader);
  document.getElementById('btnLeader').classList.toggle('active', isLeader);
}

// ─── Toast ────────────────────────────────────────────────────────────────────
let toastTimeout;
function showToast(msg) {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove('show'), 2500);
}

// ─── Utils ────────────────────────────────────────────────────────────────────
function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
