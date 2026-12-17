import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { config, getIceServers } from './config/env.js';
import { userStore } from './services/userStore.service.js';
import { fcmService } from './services/fcm.service.js';
import { voiceCallService } from './services/voiceCall.service.js';
import { setupVoiceCallSocket, broadcastUsers } from './sockets/voiceCall.socket.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.resolve(__dirname, '../public')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

setupVoiceCallSocket(io);

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'voice-call-server',
    mode: '1-to-1-audio',
    fcmEnabled: fcmService.isEnabled(),
    registeredUsers: userStore.getAllUsers().length,
    uptimeSec: Math.round(process.uptime()),
  });
});

app.get('/api/webrtc/config', (_req, res) => {
  res.json({
    iceServers: getIceServers(),
  });
});

/**
 * Persistent user registration via HTTP (saves userId, userName, fcmToken)
 */
app.post('/api/users/register', (req, res) => {
  const { userId, userName, fcmToken } = req.body || {};
  if (!userId || !String(userId).trim()) {
    return res.status(400).json({ ok: false, error: 'userId is required' });
  }
  const user = userStore.upsertUser({ userId, userName, fcmToken });
  broadcastUsers(io);
  broadcastUsers(io.of('/voice-call'));
  res.json({ ok: true, user });
});

app.get('/api/users', (_req, res) => {
  const users = voiceCallService.getAllUsers();
  res.json({ count: users.length, users });
});

app.get('/api/users/online', (_req, res) => {
  const users = voiceCallService.getOnlineUsers();
  res.json({ count: users.length, users });
});

app.get('/api/calls/active', (_req, res) => {
  const calls = voiceCallService.getActiveCallsSnapshot();
  res.json({ count: calls.length, calls });
});

server.listen(config.port, () => {
  const ice = getIceServers();
  console.log(`\n========================================`);
  console.log(` 1-to-1 Voice Call Server running`);
  console.log(` URL: http://localhost:${config.port}`);
  console.log(` STUN/TURN servers loaded: ${ice.length}`);
  console.log(` FCM Push enabled: ${fcmService.isEnabled()}`);
  console.log(`========================================\n`);
});

export { app, server, io };
