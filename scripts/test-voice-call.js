import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { io as createClient } from 'socket.io-client';

// Use an isolated port so tests don't collide with a running dev server on 5000
process.env.PORT = '5099';

const { server } = await import('../src/server.js');
const { config } = await import('../src/config/env.js');

const BASE_URL = `http://localhost:${config.port}`;
const USERS_FILE = path.resolve(config.projectRoot, 'data/users.json');

function onceEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for '${event}'`)), timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

async function runTests() {
  let alice;
  let bob;
  let bobReconnected;
  let charlie;

  try {
    // 1. Verify REST endpoints & .env STUN/TURN config
    const healthRes = await fetch(`${BASE_URL}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, '1-to-1-audio');
    console.log('PASS: GET /health');

    const webrtcRes = await fetch(`${BASE_URL}/api/webrtc/config`);
    assert.equal(webrtcRes.status, 200);
    const webrtc = await webrtcRes.json();
    assert.ok(Array.isArray(webrtc.iceServers) && webrtc.iceServers.length >= 2, 'Expected STUN + TURN servers from .env');
    console.log('PASS: GET /api/webrtc/config');

    // 2. Connect & register Alice, Bob (with fcmToken), and Charlie
    alice = createClient(BASE_URL);
    bob = createClient(BASE_URL);
    charlie = createClient(BASE_URL);

    await Promise.all([
      onceEvent(alice, 'connect'),
      onceEvent(bob, 'connect'),
      onceEvent(charlie, 'connect'),
    ]);

    const regA = await emitAck(alice, 'register', { userId: 'alice', userName: 'Alice' });
    const regB = await emitAck(bob, 'register', { userId: 'bob', userName: 'Bob', fcmToken: 'dummy-fcm-token-bob' });
    const regC = await emitAck(charlie, 'register', { userId: 'charlie', userName: 'Charlie' });
    assert.equal(regA.ok, true);
    assert.equal(regB.ok, true);
    assert.equal(regC.ok, true);
    console.log('PASS: User registration with FCM token');

    // 3. Disconnect Bob & verify Bob stays registered in /api/users (offline, hasFcmToken: true)
    bob.disconnect();
    await new Promise((r) => setTimeout(r, 100));

    const usersRes = await fetch(`${BASE_URL}/api/users`);
    const usersData = await usersRes.json();
    const bobRecord = usersData.users.find((u) => u.userId === 'bob');
    assert.ok(bobRecord, 'Bob should remain registered after disconnect');
    assert.equal(bobRecord.online, false);
    assert.equal(bobRecord.hasFcmToken, true);
    console.log('PASS: Persistent registration after disconnect');

    // 4. Alice calls offline Bob (simulates FCM push wake-up) -> Bob reconnects & accepts
    const initOfflineRes = await emitAck(alice, 'call:initiate', { calleeId: 'bob' });
    assert.equal(initOfflineRes.ok, true);
    assert.ok(initOfflineRes.callId);

    // Busy check: Charlie tries to call Bob while Bob is ringing
    const busyRes = await emitAck(charlie, 'call:initiate', { calleeId: 'bob' });
    assert.equal(busyRes.ok, false);
    assert.match(busyRes.error, /busy/i);
    console.log('PASS: Busy check blocks 3rd party during offline ring');

    // Bob wakes up, reconnects socket, registers, and accepts callId
    bobReconnected = createClient(BASE_URL);
    await onceEvent(bobReconnected, 'connect');
    await emitAck(bobReconnected, 'register', { userId: 'bob', userName: 'Bob' });

    const acceptedPromise = onceEvent(alice, 'call:accepted');
    const acceptRes = await emitAck(bobReconnected, 'call:accept', { callId: initOfflineRes.callId });
    assert.equal(acceptRes.ok, true);
    const accepted = await acceptedPromise;
    assert.equal(accepted.callId, initOfflineRes.callId);
    console.log('PASS: Offline call -> reconnect -> call:accept -> call:accepted');

    // 5. WebRTC SDP Offer, Answer, ICE Candidate, Mute relay on reconnected socket
    const offerPromise = onceEvent(bobReconnected, 'call:offer');
    await emitAck(alice, 'call:offer', { callId: initOfflineRes.callId, sdp: { type: 'offer', sdp: 'v=0...' } });
    const offer = await offerPromise;
    assert.equal(offer.sdp.type, 'offer');

    const answerPromise = onceEvent(alice, 'call:answer');
    await emitAck(bobReconnected, 'call:answer', { callId: initOfflineRes.callId, sdp: { type: 'answer', sdp: 'v=0...' } });
    const answer = await answerPromise;
    assert.equal(answer.sdp.type, 'answer');

    const icePromise = onceEvent(bobReconnected, 'call:ice-candidate');
    await emitAck(alice, 'call:ice-candidate', { callId: initOfflineRes.callId, candidate: { candidate: 'candidate:1...' } });
    const ice = await icePromise;
    assert.ok(ice.candidate);

    const mutePromise = onceEvent(bobReconnected, 'call:peer-mute');
    await emitAck(alice, 'call:toggle-mute', { callId: initOfflineRes.callId, muted: true });
    const mute = await mutePromise;
    assert.equal(mute.muted, true);
    console.log('PASS: SDP Offer, Answer, ICE Candidate, and Mute relay');

    // 6. End call
    const endedAPromise = onceEvent(alice, 'call:ended');
    const endedBPromise = onceEvent(bobReconnected, 'call:ended');
    const endRes = await emitAck(alice, 'call:end', { callId: initOfflineRes.callId, reason: 'hangup' });
    assert.equal(endRes.ok, true);
    await Promise.all([endedAPromise, endedBPromise]);
    console.log('PASS: call:end -> call:ended on both peers');

    // 7. Reject flow: Charlie calls online Bob -> Bob rejects
    const incoming2Promise = onceEvent(bobReconnected, 'call:incoming');
    const init2Res = await emitAck(charlie, 'call:initiate', { calleeId: 'bob' });
    await incoming2Promise;

    const rejectedPromise = onceEvent(charlie, 'call:rejected');
    await emitAck(bobReconnected, 'call:reject', { callId: init2Res.callId, reason: 'declined' });
    const rejected = await rejectedPromise;
    assert.equal(rejected.reason, 'declined');
    console.log('PASS: call:reject -> call:rejected');

    console.log('\nALL 1-TO-1 VOICE CALL TESTS PASSED!');
  } finally {
    alice?.disconnect();
    bob?.disconnect();
    bobReconnected?.disconnect();
    charlie?.disconnect();
    server.close();
    // Clean up test data file
    if (fs.existsSync(USERS_FILE)) {
      fs.unlinkSync(USERS_FILE);
    }
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  server.close();
  process.exit(1);
});
