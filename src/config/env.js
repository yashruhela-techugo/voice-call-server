import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load this project's own .env file
const envPath = path.resolve(__dirname, '../../.env');
dotenv.config({ path: envPath });

export const config = {
  port: Number(process.env.PORT) || 5000,
  ringTimeoutMs: Number(process.env.CALL_RING_TIMEOUT_MS) || 40000,
  projectRoot: path.resolve(__dirname, '../..'),
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
};

/**
 * Build WebRTC ICE Servers (STUN + TURN) from local .env
 */
export function getIceServers() {
  const stunUrls = process.env.STUN_SERVERS
    ? process.env.STUN_SERVERS.split(',').map((s) => s.trim()).filter(Boolean)
    : [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
      ];

  const iceServers = [{ urls: stunUrls }];

  if (process.env.TURN_URL) {
    const turnConfig = {
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
    };
    if (process.env.TURN_USERNAME) {
      turnConfig.username = process.env.TURN_USERNAME;
    }
    if (process.env.TURN_CREDENTIAL) {
      turnConfig.credential = process.env.TURN_CREDENTIAL;
    }
    iceServers.push(turnConfig);
  }

  return iceServers;
}
