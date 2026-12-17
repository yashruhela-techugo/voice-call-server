# Frontend & Mobile App Integration Guide — 1-to-1 Voice Call

The backend (`voice-call-server`) is **100% ready** with:
- Persistent user registration (`userId`, `userName`, `fcmToken` saved across disconnects)
- High-priority Firebase Cloud Messaging (FCM) data pushes for **closed/backgrounded apps**
- 1-to-1 WebRTC signaling over Socket.IO (`/` or `/voice-call`)
- STUN & TURN server config at `GET /api/webrtc/config`

---

## What You Need to Implement on the Frontend / Mobile App

### 1. Required Permissions (Android / iOS)
- **Microphone:** `RECORD_AUDIO` (for WebRTC voice)
- **Notifications (Android 13+):** `POST_NOTIFICATIONS`
- **Full-Screen Incoming Call Popup (Android):** `USE_FULL_SCREEN_INTENT` (allows ringing & showing Accept/Reject over the lock screen when the app is closed)

---

### 2. Persistent Auto-Registration + FCM Token
Users should **never** have to manually re-register after closing or reopening the app.

1. On first login/setup, save `{ userId, userName }` locally (`AsyncStorage` / `SharedPreferences`).
2. Get the device's FCM token (`FirebaseMessaging.getToken()`).
3. Also listen for token refreshes (`onTokenRefresh`) and re-send to the backend.
4. **Every time** the app opens or Socket.IO connects/reconnects:
   ```js
   socket.emit('register', {
     userId: savedUserId,
     userName: savedUserName,
     fcmToken: currentFcmToken,
   }, (res) => {
     // res = { ok: true, user: { userId, userName, fcmToken, online: true } }
   });
   ```
   *(Optional HTTP alternative before socket connects: `POST /api/users/register` with `{ userId, userName, fcmToken }`.)*

---

### 3. Handling Incoming Calls When App Is Closed / Backgrounded (FCM)
When the callee's app is **closed**, the backend sends a **high-priority data-only FCM push** (no `notification` block, so your background handler always runs):

**Incoming Call Push Payload (`remoteMessage.data`):**
```json
{
  "type": "incoming_call",
  "callId": "556fcaf0-42f3-4a54-9f4a-8f4b15c81248",
  "callerId": "alice",
  "callerName": "Alice"
}
```

**Call Cancelled / Timed Out Push Payload (`remoteMessage.data`):**
```json
{
  "type": "call_ended",
  "callId": "556fcaf0-42f3-4a54-9f4a-8f4b15c81248",
  "reason": "cancelled"
}
```

**Recommended Native Incoming Call UI Libraries:**
- **Flutter:** `flutter_callkit_incoming`
- **React Native:** `react-native-callkeep` + `@notifee/react-native`
- **Native Android (Kotlin/Java):** `FullScreenIntent` Notification + `ConnectionService`

**What Your Background Handler Must Do:**
1. If `data.type === 'incoming_call'`: Trigger the native incoming call ring/popup with `callId`, `callerName`, Accept, and Reject buttons.
2. If `data.type === 'call_ended'`: Dismiss the incoming call popup immediately.

---

### 4. Exact Call Flow (Online & Wake-Up From Closed State)

#### Step A: Fetch STUN / TURN Config
Call `GET /api/webrtc/config` once on startup (or before creating `RTCPeerConnection`) and pass `data.iceServers` into `new RTCPeerConnection({ iceServers })`.

#### Step B: Caller Flow
1. Request microphone permission (`audio: true, video: false`).
2. Emit `call:initiate` with `{ calleeId }`.
   - Callback returns `{ ok: true, callId, status: 'ringing', delivery: 'socket' | 'fcm' }`.
3. Show **"Calling / Ringing..."** UI (with a **Cancel** button that emits `call:cancel { callId }`).
4. Wait for **`call:accepted`** (`{ callId, calleeId, calleeName }`).
5. Create `RTCPeerConnection({ iceServers })`, add local audio track, create SDP **Offer**, `setLocalDescription(offer)`, and emit `call:offer { callId, sdp: offer }`.
6. On **`call:answer`**, call `setRemoteDescription(sdp)`.
7. Exchange **`call:ice-candidate`** (`{ callId, candidate }`) in both directions.

#### Step C: Callee Flow (App Open OR Woken Up From Killed State)
1. **If app is open:** Listen to socket event `call:incoming` (`{ callId, callerId, callerName }`).
   **If app was closed:** Background FCM handler receives `data.type === 'incoming_call'` and shows the native Accept/Reject popup.
2. **If user taps Reject:**
   - Ensure socket is connected & registered, then emit `call:reject { callId, reason: 'declined' }`.
3. **If user taps Accept:**
   1. Open/wake the app and request microphone permission (`audio: true, video: false`).
   2. Connect Socket.IO (if not already connected) and emit **`register`** (`{ userId, userName, fcmToken }`).
   3. Create `RTCPeerConnection({ iceServers })` and add local audio track.
   4. Emit **`call:accept`** with `{ callId }`.
   5. Wait for **`call:offer`** -> `setRemoteDescription(offer)` -> create SDP **Answer** -> `setLocalDescription(answer)` -> emit **`call:answer { callId, sdp: answer }`**.
   6. Exchange **`call:ice-candidate`** until ICE connects and remote audio plays!

#### Step D: In-Call Controls & Cleanup
- **Mute / Unmute:** Toggle `audioTrack.enabled` locally and emit `call:toggle-mute { callId, muted: true|false }`. Listen to `call:peer-mute` (`{ muted }`) to show "Muted" on the other user's UI.
- **Hang Up:** Emit `call:end { callId, reason: 'hangup' }`.
- **Cleanup:** On `call:ended` or `call:rejected`, close `RTCPeerConnection`, stop local mic tracks, dismiss any CallKit UI, and return to idle screen.

---

## 5. API & Socket Quick Reference

### REST Endpoints
- `GET /health` — Check `ok: true`, `fcmEnabled: true`, `registeredUsers`
- `GET /api/webrtc/config` — Returns `{ iceServers }` (STUN + TURN)
- `POST /api/users/register` — `{ userId, userName, fcmToken }`
- `GET /api/users` — All registered users (`online`, `inCall`, `hasFcmToken`)
- `GET /api/calls/active` — Active call sessions

### Socket.IO Namespaces
Connect to `/` or `/voice-call` (both support all events):
- **Client -> Server:** `register`, `call:initiate`, `call:accept`, `call:reject`, `call:cancel`, `call:offer`, `call:answer`, `call:ice-candidate`, `call:toggle-mute`, `call:end`
- **Server -> Client:** `users:online`, `call:incoming`, `call:accepted`, `call:rejected`, `call:offer`, `call:answer`, `call:ice-candidate`, `call:peer-mute`, `call:ended`
