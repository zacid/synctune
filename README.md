# SyncTune 🎵

Synchronized YouTube listening for you and your friends. Built with Node.js, Express, and Socket.io.

## Features

- **Real-time sync** — play, pause, and seek are instantly broadcast to everyone in the room
- **Leader system** — anyone can claim the leader role to control playback for the whole room
- **Shared playlist** — add YouTube URLs, click to play, remove items
- **Live chat** — message your friends while you listen
- **Drift correction** — timestamp is synced on every play/pause/seek event
- **Late-joiner sync** — when your friend opens the link, they jump to the current position

## Quick Start

```bash
# Install dependencies
npm install

# Start the server
npm start

# Or for development with auto-reload
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## Usage

1. Go to `http://localhost:3000`, enter your name, and click **Create Room**
2. Copy the room URL and send it to your friend
3. Paste a YouTube URL into the playlist and press **Add**
4. Press play — your friend's player will sync automatically

## How Sync Works

The server acts as a relay. When you play/pause/seek, your client sends a `playback` event with the current timestamp to the server. The server broadcasts it to everyone else in the room. Each client then seeks to that timestamp and applies the action.

This means:
- No audio data is transmitted — each browser streams YouTube independently
- Latency is minimal (just the WebSocket round-trip)
- The leader concept prevents conflicts: the last person to act wins

## Deploying

### Railway / Render / Fly.io

Push the repo and set your start command to `npm start`. No environment variables needed.

### Self-hosted with nginx

```nginx
location / {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";  # Required for WebSockets
    proxy_set_header Host $host;
}
```

## Project Structure

```
synctune/
├── src/
│   └── server.js        # Express + Socket.io server
├── public/
│   ├── index.html       # Landing page
│   ├── room.html        # Room page
│   ├── css/
│   │   └── room.css     # Styles
│   └── js/
│       └── room.js      # Client-side sync logic
└── package.json
```
