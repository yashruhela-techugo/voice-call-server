import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/env.js';

const DATA_DIR = path.resolve(config.projectRoot, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

/**
 * Lightweight persistent user store backed by data/users.json.
 * Keeps registered users and their FCM tokens across disconnects and restarts.
 */
class UserStoreService {
  constructor() {
    this.users = new Map();
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(USERS_FILE)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(USERS_FILE, '[]', 'utf8');
        return;
      }
      const raw = fs.readFileSync(USERS_FILE, 'utf8');
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const u of list) {
          if (u?.userId) this.users.set(u.userId, u);
        }
      }
    } catch (err) {
      console.error('[UserStore] Failed to load users.json:', err.message);
    }
  }

  persist() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const data = JSON.stringify(Array.from(this.users.values()), null, 2);
      fs.writeFileSync(USERS_FILE, data, 'utf8');
    } catch (err) {
      console.error('[UserStore] Failed to save users.json:', err.message);
    }
  }

  upsertUser({ userId, userName, fcmToken }) {
    const cleanId = String(userId).trim();
    const existing = this.users.get(cleanId);
    const now = Date.now();

    const record = {
      userId: cleanId,
      userName: (userName && String(userName).trim()) || existing?.userName || cleanId,
      fcmToken: fcmToken !== undefined && fcmToken !== null && String(fcmToken).trim()
        ? String(fcmToken).trim()
        : (existing?.fcmToken || null),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    this.users.set(cleanId, record);
    this.persist();
    return record;
  }

  getUser(userId) {
    return this.users.get(userId) || null;
  }

  getAllUsers() {
    return Array.from(this.users.values());
  }
}

export const userStore = new UserStoreService();
