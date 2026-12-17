import { voiceCallService } from '../services/voiceCall.service.js';

function ack(callback, payload) {
  if (typeof callback === 'function') {
    callback(payload);
  }
}

function broadcastUsers(nsp) {
  nsp.emit('users:online', {
    users: voiceCallService.getAllUsers(),
  });
}

function registerNamespace(nsp) {
  nsp.on('connection', (socket) => {
    console.log(`[VoiceCall] Socket connected: ${socket.id}`);

    // Optional auto-registration via handshake query
    const { userId: qUserId, userName: qUserName, fcmToken: qFcmToken } = socket.handshake.query || {};
    if (qUserId) {
      voiceCallService.registerUser(socket.id, {
        userId: qUserId,
        userName: qUserName,
        fcmToken: qFcmToken,
      });
      broadcastUsers(nsp);
    }

    // 1. Register user identity + optional FCM token (persists across disconnects)
    socket.on('register', (payload = {}, callback) => {
      try {
        const user = voiceCallService.registerUser(socket.id, payload);
        console.log(`[VoiceCall] Registered: ${user.userId} (${user.userName})`);
        broadcastUsers(nsp);
        ack(callback, { ok: true, user });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 2. Initiate 1-to-1 voice call (online socket OR offline FCM push)
    socket.on('call:initiate', async (payload = {}, callback) => {
      try {
        const caller = voiceCallService.getUserBySocketId(socket.id);
        if (!caller) {
          throw new Error('Please register before calling');
        }
        const calleeId = payload.calleeId || payload.targetUserId || payload.to;
        const result = await voiceCallService.initiateCall({
          callerId: caller.userId,
          calleeId,
          nsp,
        });
        console.log(`[VoiceCall] Call ${result.callId}: ${caller.userId} -> ${calleeId} (${result.delivery})`);
        broadcastUsers(nsp);
        ack(callback, { ok: true, ...result });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 3. Accept incoming call
    socket.on('call:accept', (payload = {}, callback) => {
      try {
        const callee = voiceCallService.getUserBySocketId(socket.id);
        if (!callee) throw new Error('Not registered');

        const result = voiceCallService.acceptCall({
          calleeId: callee.userId,
          callId: payload.callId,
          nsp,
        });
        console.log(`[VoiceCall] Call accepted: ${payload.callId}`);
        ack(callback, { ok: true, ...result });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 4. Reject incoming call
    socket.on('call:reject', (payload = {}, callback) => {
      try {
        const callee = voiceCallService.getUserBySocketId(socket.id);
        if (!callee) throw new Error('Not registered');

        const result = voiceCallService.rejectCall({
          calleeId: callee.userId,
          callId: payload.callId,
          reason: payload.reason || 'declined',
          nsp,
        });
        broadcastUsers(nsp);
        ack(callback, { ok: true, ...result });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 5. Cancel outgoing ringing call
    socket.on('call:cancel', async (payload = {}, callback) => {
      try {
        const caller = voiceCallService.getUserBySocketId(socket.id);
        if (!caller) throw new Error('Not registered');

        const result = await voiceCallService.cancelCall({
          callerId: caller.userId,
          callId: payload.callId,
          nsp,
        });
        broadcastUsers(nsp);
        ack(callback, { ok: true, ...result });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 6. WebRTC Signaling Relays (SDP Offer, Answer, ICE Candidate)
    socket.on('call:offer', (payload = {}, callback) => {
      try {
        const sender = voiceCallService.getUserBySocketId(socket.id);
        if (!sender) throw new Error('Not registered');

        voiceCallService.relaySignal({
          senderId: sender.userId,
          callId: payload.callId,
          event: 'call:offer',
          payload: { sdp: payload.sdp || payload.offer },
          nsp,
        });
        ack(callback, { ok: true });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    socket.on('call:answer', (payload = {}, callback) => {
      try {
        const sender = voiceCallService.getUserBySocketId(socket.id);
        if (!sender) throw new Error('Not registered');

        voiceCallService.relaySignal({
          senderId: sender.userId,
          callId: payload.callId,
          event: 'call:answer',
          payload: { sdp: payload.sdp || payload.answer },
          nsp,
        });
        ack(callback, { ok: true });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    socket.on('call:ice-candidate', (payload = {}, callback) => {
      try {
        const sender = voiceCallService.getUserBySocketId(socket.id);
        if (!sender) return;

        voiceCallService.relaySignal({
          senderId: sender.userId,
          callId: payload.callId,
          event: 'call:ice-candidate',
          payload: { candidate: payload.candidate },
          nsp,
        });
        ack(callback, { ok: true });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 7. Audio Mute Toggle Notification
    socket.on('call:toggle-mute', (payload = {}, callback) => {
      try {
        const sender = voiceCallService.getUserBySocketId(socket.id);
        if (!sender) throw new Error('Not registered');

        voiceCallService.relaySignal({
          senderId: sender.userId,
          callId: payload.callId,
          event: 'call:peer-mute',
          payload: { muted: Boolean(payload.muted) },
          nsp,
        });
        ack(callback, { ok: true });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 8. End / Hangup Call
    socket.on('call:end', (payload = {}, callback) => {
      try {
        const sender = voiceCallService.getUserBySocketId(socket.id);
        const result = voiceCallService.endCall({
          senderId: sender?.userId,
          callId: payload.callId,
          reason: payload.reason || 'normal',
          nsp,
        });
        console.log(`[VoiceCall] Call ended: ${payload.callId}`);
        broadcastUsers(nsp);
        ack(callback, { ok: true, ...result });
      } catch (err) {
        ack(callback, { ok: false, error: err.message });
      }
    });

    // 9. Disconnect cleanup (keeps user registered in userStore)
    socket.on('disconnect', () => {
      const disconnectedUserId = voiceCallService.handleDisconnect(socket.id, nsp);
      if (disconnectedUserId) {
        console.log(`[VoiceCall] Socket offline: ${disconnectedUserId} (kept registered)`);
        broadcastUsers(nsp);
      }
    });
  });
}

export function setupVoiceCallSocket(io) {
  registerNamespace(io);
  registerNamespace(io.of('/voice-call'));
}

export { broadcastUsers };
