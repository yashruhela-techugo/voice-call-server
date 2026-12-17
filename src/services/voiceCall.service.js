import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { userStore } from './userStore.service.js';
import { fcmService } from './fcm.service.js';

/**
 * 1-to-1 Voice Call & Presence Manager.
 * - Registered users & FCM tokens persist in userStore (data/users.json).
 * - Live socket connections are tracked in onlineSockets.
 * - Supports waking up offline/killed apps via high-priority FCM push.
 */
class VoiceCallService {
  constructor() {
    this.onlineSockets = new Map(); // userId -> socketId
    this.socketToUser = new Map(); // socketId -> userId
    this.activeCalls = new Map(); // callId -> CallSession
    this.userCallMap = new Map(); // userId -> callId
  }

  /**
   * Register or update a user persistently and bind their active socket.
   */
  registerUser(socketId, { userId, userName, fcmToken } = {}) {
    const cleanId = (userId && String(userId).trim()) || `user_${socketId.slice(0, 6)}`;

    const prevUserId = this.socketToUser.get(socketId);
    if (prevUserId && prevUserId !== cleanId) {
      this.onlineSockets.delete(prevUserId);
    }

    const user = userStore.upsertUser({ userId: cleanId, userName, fcmToken });
    this.onlineSockets.set(cleanId, socketId);
    this.socketToUser.set(socketId, cleanId);

    return {
      ...user,
      socketId,
      online: true,
    };
  }

  /**
   * Mark socket offline on disconnect (user remains registered in userStore).
   */
  unregisterSocket(socketId) {
    const userId = this.socketToUser.get(socketId);
    if (!userId) return null;

    this.socketToUser.delete(socketId);
    if (this.onlineSockets.get(userId) === socketId) {
      this.onlineSockets.delete(userId);
    }
    return userId;
  }

  getUserBySocketId(socketId) {
    const userId = this.socketToUser.get(socketId);
    return userId ? userStore.getUser(userId) : null;
  }

  getSocketId(userId) {
    return this.onlineSockets.get(userId) || null;
  }

  /**
   * Return all registered users with live online & inCall status.
   */
  getAllUsers() {
    return userStore.getAllUsers().map((u) => ({
      userId: u.userId,
      userName: u.userName,
      online: this.onlineSockets.has(u.userId),
      inCall: this.userCallMap.has(u.userId),
      hasFcmToken: Boolean(u.fcmToken),
      updatedAt: u.updatedAt,
    }));
  }

  getOnlineUsers() {
    return this.getAllUsers().filter((u) => u.online);
  }

  /**
   * Initiate a 1-to-1 voice call (works whether callee is online or app-closed with FCM).
   */
  async initiateCall({ callerId, calleeId, nsp }) {
    if (!callerId || !calleeId) {
      throw new Error('Both callerId and calleeId are required');
    }
    if (callerId === calleeId) {
      throw new Error('Cannot call yourself');
    }

    const caller = userStore.getUser(callerId);
    if (!caller || !this.onlineSockets.has(callerId)) {
      throw new Error('You must register before initiating a call');
    }

    const callee = userStore.getUser(calleeId);
    if (!callee) {
      throw new Error(`User '${calleeId}' is not registered`);
    }

    const calleeSocketId = this.onlineSockets.get(calleeId);
    if (!calleeSocketId && !callee.fcmToken) {
      throw new Error(`User '${callee.userName}' is offline and has no push token registered`);
    }

    if (this.userCallMap.has(callerId)) {
      throw new Error('You are already on an active call');
    }
    if (this.userCallMap.has(calleeId)) {
      throw new Error(`User '${callee.userName}' is currently busy on another call`);
    }

    const callId = crypto.randomUUID();
    const call = {
      callId,
      callerId: caller.userId,
      callerName: caller.userName,
      calleeId: callee.userId,
      calleeName: callee.userName,
      status: 'ringing',
      startedAt: Date.now(),
      connectedAt: null,
      endedAt: null,
      ringTimeoutTimer: null,
    };

    call.ringTimeoutTimer = setTimeout(() => {
      this.handleTimeout(callId, nsp);
    }, config.ringTimeoutMs);

    this.activeCalls.set(callId, call);
    this.userCallMap.set(caller.userId, callId);
    this.userCallMap.set(callee.userId, callId);

    let delivery = 'socket';

    if (calleeSocketId && nsp) {
      nsp.to(calleeSocketId).emit('call:incoming', {
        callId,
        callerId: caller.userId,
        callerName: caller.userName,
      });
    } else if (callee.fcmToken) {
      const pushRes = await fcmService.sendIncomingCallPush({
        fcmToken: callee.fcmToken,
        callId,
        callerId: caller.userId,
        callerName: caller.userName,
      });
      delivery = pushRes.sent ? 'fcm' : `fcm_failed:${pushRes.reason}`;
    }

    return {
      callId,
      callerId: caller.userId,
      calleeId: callee.userId,
      calleeName: callee.userName,
      status: call.status,
      delivery,
    };
  }

  /**
   * Callee accepts an incoming 1-to-1 call (supports reconnected socket after FCM wake-up).
   */
  acceptCall({ calleeId, callId, nsp }) {
    const call = this.activeCalls.get(callId);
    if (!call) {
      throw new Error('Call session not found or already ended');
    }
    if (call.calleeId !== calleeId) {
      throw new Error('Unauthorized to accept this call');
    }
    if (call.status !== 'ringing') {
      throw new Error(`Cannot accept call in '${call.status}' state`);
    }

    this.clearRingTimer(call);
    call.status = 'connected';
    call.connectedAt = Date.now();

    const callerSocketId = this.onlineSockets.get(call.callerId);
    if (nsp && callerSocketId) {
      nsp.to(callerSocketId).emit('call:accepted', {
        callId,
        calleeId: call.calleeId,
        calleeName: call.calleeName,
      });
    }

    return {
      callId,
      status: call.status,
      connectedAt: call.connectedAt,
    };
  }

  /**
   * Callee rejects an incoming call.
   */
  rejectCall({ calleeId, callId, reason = 'declined', nsp }) {
    const call = this.activeCalls.get(callId);
    if (!call) {
      return { ok: true, alreadyEnded: true };
    }
    if (call.calleeId !== calleeId) {
      throw new Error('Unauthorized to reject this call');
    }

    this.clearRingTimer(call);
    call.status = 'rejected';
    call.endedAt = Date.now();

    const callerSocketId = this.onlineSockets.get(call.callerId);
    if (nsp && callerSocketId) {
      nsp.to(callerSocketId).emit('call:rejected', {
        callId,
        calleeId: call.calleeId,
        reason,
      });
    }

    this.cleanupCall(callId);
    return { ok: true, callId, reason };
  }

  /**
   * Caller cancels a ringing call before it is answered.
   */
  async cancelCall({ callerId, callId, nsp }) {
    const call = this.activeCalls.get(callId);
    if (!call) {
      return { ok: true, alreadyEnded: true };
    }
    if (call.callerId !== callerId) {
      throw new Error('Unauthorized to cancel this call');
    }

    this.clearRingTimer(call);
    call.status = 'cancelled';
    call.endedAt = Date.now();

    const calleeSocketId = this.onlineSockets.get(call.calleeId);
    if (nsp && calleeSocketId) {
      nsp.to(calleeSocketId).emit('call:ended', {
        callId,
        reason: 'cancelled',
      });
    } else {
      const callee = userStore.getUser(call.calleeId);
      if (callee?.fcmToken) {
        await fcmService.sendCallEndedPush({
          fcmToken: callee.fcmToken,
          callId,
          reason: 'cancelled',
        });
      }
    }

    this.cleanupCall(callId);
    return { ok: true, callId };
  }

  /**
   * Relay SDP Offer, SDP Answer, or ICE Candidate to the other peer.
   */
  relaySignal({ senderId, callId, event, payload, nsp }) {
    const call = this.activeCalls.get(callId);
    if (!call) {
      if (event === 'call:ice-candidate') return;
      throw new Error('Call session not found');
    }

    const targetUserId = this.getOppositeUserId(call, senderId);
    if (!targetUserId) {
      throw new Error('Sender is not part of this call');
    }

    const targetSocketId = this.onlineSockets.get(targetUserId);
    if (nsp && targetSocketId) {
      nsp.to(targetSocketId).emit(event, {
        ...payload,
        callId,
        fromUserId: senderId,
      });
    }
  }

  /**
   * End an active or ringing call (by either party or server).
   */
  endCall({ senderId, callId, reason = 'normal', nsp }) {
    const call = this.activeCalls.get(callId);
    if (!call) {
      return { ok: true, alreadyEnded: true };
    }

    if (
      senderId &&
      senderId !== 'system' &&
      call.callerId !== senderId &&
      call.calleeId !== senderId
    ) {
      throw new Error('Unauthorized to end this call');
    }

    this.clearRingTimer(call);
    call.status = 'ended';
    call.endedAt = Date.now();

    const durationSec = call.connectedAt
      ? Math.round((call.endedAt - call.connectedAt) / 1000)
      : 0;

    if (nsp) {
      const endPayload = {
        callId,
        reason,
        endedBy: senderId,
        durationSec,
      };
      const callerSocketId = this.onlineSockets.get(call.callerId);
      const calleeSocketId = this.onlineSockets.get(call.calleeId);
      if (callerSocketId) nsp.to(callerSocketId).emit('call:ended', endPayload);
      if (calleeSocketId) nsp.to(calleeSocketId).emit('call:ended', endPayload);
    }

    this.cleanupCall(callId);
    return { ok: true, callId, durationSec };
  }

  /**
   * Handle socket disconnection:
   * - User stays in persistent userStore.
   * - Only end call if it is already connected (if ringing via FCM, callee may be waking up).
   */
  handleDisconnect(socketId, nsp) {
    const userId = this.unregisterSocket(socketId);
    if (!userId) return null;

    const callId = this.userCallMap.get(userId);
    if (callId) {
      const call = this.activeCalls.get(callId);
      if (call && (call.status === 'connected' || call.callerId === userId)) {
        this.endCall({
          senderId: userId,
          callId,
          reason: 'peer_disconnected',
          nsp,
        });
      }
    }

    return userId;
  }

  async handleTimeout(callId, nsp) {
    const call = this.activeCalls.get(callId);
    if (!call || call.status !== 'ringing') return;

    call.status = 'timeout';
    call.endedAt = Date.now();

    const callerSocketId = this.onlineSockets.get(call.callerId);
    const calleeSocketId = this.onlineSockets.get(call.calleeId);

    if (nsp && callerSocketId) {
      nsp.to(callerSocketId).emit('call:rejected', {
        callId,
        calleeId: call.calleeId,
        reason: 'timeout',
      });
    }

    if (nsp && calleeSocketId) {
      nsp.to(calleeSocketId).emit('call:ended', {
        callId,
        reason: 'timeout',
      });
    } else {
      const callee = userStore.getUser(call.calleeId);
      if (callee?.fcmToken) {
        await fcmService.sendCallEndedPush({
          fcmToken: callee.fcmToken,
          callId,
          reason: 'timeout',
        });
      }
    }

    this.cleanupCall(callId);
  }

  getOppositeUserId(call, senderId) {
    if (call.callerId === senderId) return call.calleeId;
    if (call.calleeId === senderId) return call.callerId;
    return null;
  }

  clearRingTimer(call) {
    if (call.ringTimeoutTimer) {
      clearTimeout(call.ringTimeoutTimer);
      call.ringTimeoutTimer = null;
    }
  }

  cleanupCall(callId) {
    const call = this.activeCalls.get(callId);
    if (!call) return;

    this.clearRingTimer(call);
    this.userCallMap.delete(call.callerId);
    this.userCallMap.delete(call.calleeId);
    this.activeCalls.delete(callId);
  }

  getActiveCallsSnapshot() {
    return Array.from(this.activeCalls.values()).map((c) => ({
      callId: c.callId,
      callerId: c.callerId,
      callerName: c.callerName,
      calleeId: c.calleeId,
      calleeName: c.calleeName,
      status: c.status,
      startedAt: c.startedAt,
      connectedAt: c.connectedAt,
    }));
  }
}

export const voiceCallService = new VoiceCallService();
