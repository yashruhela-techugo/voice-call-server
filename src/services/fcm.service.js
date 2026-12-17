import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { config } from '../config/env.js';

class FcmService {
  constructor() {
    this.initialized = false;
    this.init();
  }

  init() {
    try {
      let serviceAccount = null;

      if (config.firebaseServiceAccountJson) {
        serviceAccount = JSON.parse(config.firebaseServiceAccountJson);
      } else if (config.firebaseServiceAccountPath) {
        const resolved = path.resolve(config.projectRoot, config.firebaseServiceAccountPath);
        if (fs.existsSync(resolved)) {
          serviceAccount = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        }
      }

      if (!serviceAccount) {
        console.log('[FCM] Not configured yet (set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH in .env to enable background call push)');
        return;
      }

      if (getApps().length === 0) {
        initializeApp({
          credential: cert(serviceAccount),
        });
      }

      this.initialized = true;
      console.log('[FCM] Firebase Admin initialized for background call notifications');
    } catch (err) {
      console.error('[FCM] Initialization failed:', err.message);
    }
  }

  isEnabled() {
    return this.initialized;
  }

  /**
   * Send high-priority data-only push to wake up callee app when closed/backgrounded.
   */
  async sendIncomingCallPush({ fcmToken, callId, callerId, callerName }) {
    if (!this.initialized || !fcmToken) {
      return { sent: false, reason: !this.initialized ? 'fcm_not_configured' : 'no_fcm_token' };
    }

    try {
      const messageId = await getMessaging().send({
        token: fcmToken,
        data: {
          type: 'incoming_call',
          callId: String(callId),
          callerId: String(callerId),
          callerName: String(callerName || callerId),
        },
        android: {
          priority: 'high',
          ttl: config.ringTimeoutMs,
        },
        apns: {
          headers: {
            'apns-priority': '10',
          },
          payload: {
            aps: {
              contentAvailable: true,
            },
          },
        },
      });
      return { sent: true, messageId };
    } catch (err) {
      console.error('[FCM] Failed to send incoming call push:', err.message);
      return { sent: false, reason: err.message };
    }
  }

  /**
   * Notify callee device that a ringing call was cancelled or timed out.
   */
  async sendCallEndedPush({ fcmToken, callId, reason }) {
    if (!this.initialized || !fcmToken) return { sent: false };

    try {
      await getMessaging().send({
        token: fcmToken,
        data: {
          type: 'call_ended',
          callId: String(callId),
          reason: String(reason || 'ended'),
        },
        android: {
          priority: 'high',
          ttl: 15000,
        },
      });
      return { sent: true };
    } catch (err) {
      console.error('[FCM] Failed to send call_ended push:', err.message);
      return { sent: false, reason: err.message };
    }
  }
}

export const fcmService = new FcmService();
