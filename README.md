# 1-to-1 Voice Call Server

Standalone Node.js + Socket.IO + WebRTC **1-to-1 audio calling** server with its own `.env` configuration, in-memory call/presence management, and built-in browser test client.

## Setup

```bash
npm install
npm start
```

Server starts at `http://localhost:5000` (configured in `.env`).

## Testing

### 1. Automated End-to-End Signaling Test
```bash
npm test
```

### 2. Live Browser 1-to-1 Audio Call Test
1. Start the server with `npm start`.
2. Open `http://localhost:5000` in **two browser tabs**.
3. Register Tab 1 as `alice` and Tab 2 as `bob`.
4. Click **Voice Call** next to `Bob` in Tab 1, then click **Accept** in Tab 2.
5. Allow microphone access in both tabs to test live two-way audio, mute/unmute, and hangup.

## REST Endpoints
- `GET /health` — Server status & uptime
- `GET /api/webrtc/config` — STUN/TURN ICE servers from `.env`
- `GET /api/users/online` — Registered online users
- `GET /api/calls/active` — Active 1-to-1 call sessions

## Socket.IO Events (`/` and `/voice-call` namespaces)
- `register` (`{ userId, userName }`)
- `call:initiate` (`{ calleeId }`) -> emits `call:incoming` to callee
- `call:accept` (`{ callId }`) -> emits `call:accepted` to caller
- `call:reject` (`{ callId, reason }`) -> emits `call:rejected` to caller
- `call:cancel` (`{ callId }`) -> emits `call:ended` to callee
- `call:offer` / `call:answer` / `call:ice-candidate` -> relayed 1-to-1
- `call:toggle-mute` (`{ callId, muted }`) -> emits `call:peer-mute` to peer
- `call:end` (`{ callId, reason }`) -> emits `call:ended` to both peers
