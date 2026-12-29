// Per-user BigBasket session store.
// One BB session (cookie jar + CSRF + visitor/mid/ec context + device id)
// per product user, persisted server-side under data/ (gitignored).
// Strict isolation: a session is only ever read/written by its owner id.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_FILE = join(here, '..', 'data', 'sessions.json');

export function newSession(ownerId) {
  return {
    ownerId,
    createdAt: new Date().toISOString(),
    deviceId: randomUUID().replaceAll('-', '').slice(0, 16),
    deviceMake: 'BIGULTRA',
    deviceModel: 'Web',
    cookies: {}, // name -> value, ALL Set-Cookie values replayed verbatim
    csrfToken: '',
    visitorId: '',
    mid: '',
    authToken: '',
    entryContext: 'bb-b2c',
    entryContextId: '100',
    postCheckoutEcId: '',
    bucketId: null,
    cityId: '1',
    saCityId: '1',
    addressId: '',
    member: null, // {firstName,lastName,email,mobileMasked,isSignup} — no tokens
    bootstrappedAt: null,
    lastGood: {}, // cacheKey -> {at, payload} serve-last-good on rate limit
  };
}

export class SessionStore {
  constructor(file = DEFAULT_DATA_FILE) {
    this.file = file;
    this.sessions = new Map();
    this.loaded = false;
    this.writeChain = Promise.resolve();
  }

  async load() {
    if (this.loaded) return;
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      for (const [ownerId, session] of Object.entries(parsed.sessions || {})) {
        this.sessions.set(ownerId, { ...newSession(ownerId), ...session, ownerId });
      }
    } catch {
      // No file yet / unreadable: start empty. Never invent sessions.
    }
    this.loaded = true;
  }

  async get(ownerId) {
    await this.load();
    if (!this.sessions.has(ownerId)) {
      this.sessions.set(ownerId, newSession(ownerId));
      await this.persist();
    }
    return this.sessions.get(ownerId);
  }

  async save(session) {
    await this.load();
    this.sessions.set(session.ownerId, session);
    await this.persist();
    return session;
  }

  async clearAuth(ownerId) {
    const s = await this.get(ownerId);
    s.authToken = '';
    s.mid = '';
    s.member = null;
    delete s.cookies.BBAUTHTOKEN;
    delete s.cookies._bb_mid;
    // Visitor id + device id retained, mirroring app logout behaviour.
    await this.save(s);
    return s;
  }

  async persist() {
    const snapshot = JSON.stringify({ sessions: Object.fromEntries(this.sessions) }, null, 2);
    this.writeChain = this.writeChain.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.writeChain;
  }
}

export function maskMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length < 4) return '';
  return `••••••${digits.slice(-4)}`;
}
