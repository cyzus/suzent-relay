// Pieces shared by both relay editions (Node and Cloudflare Workers).
// Everything here uses WebCrypto + standard globals, so it runs unchanged in
// Node >= 20 and inside a Worker.

export const VERSION = '1.5.0';

// ---------------------------------------------------------------------------
// Agent protocol versions (docs/PROTOCOL.md).
//
//   1  JSON text frames only; request bodies arrive whole, base64, in `hreq`.
//   2  Payload bytes travel in binary frames, and request bodies are streamed
//      to the desktop with a per-request credit window.
//
// The desktop offers `proto` in `register`; the relay answers the version it
// will speak in `registered`. Either side that never mentions it speaks 1, so
// old desktops on new relays and new desktops on old relays keep working.
// ---------------------------------------------------------------------------
export const PROTOCOL = 2;

/** Negotiated version: the lower of what the desktop offers and the relay allows. */
export function negotiateProtocol(offered, relayMax = PROTOCOL) {
    const n = Math.floor(Number(offered));
    const max = Math.max(1, Math.min(PROTOCOL, Math.floor(Number(relayMax)) || PROTOCOL));
    return Number.isFinite(n) && n >= 2 ? Math.min(n, max) : 1;
}

/** Binary frame kinds (protocol 2). */
export const BIN = Object.freeze({
    HCHUNK: 1, // agent -> relay: response body bytes
    HBODY: 2, // relay -> agent: request body bytes
    WBIN: 3, // both: a binary WebSocket message
    WTEXT: 4, // both: a text WebSocket message, UTF-8
});

/** Request body bytes the relay may send ahead of the desktop's `hack`s. */
export const BODY_WINDOW = 4 * 1024 * 1024;
/** Largest request body slice the relay puts in one frame. */
export const BODY_SLICE = 256 * 1024;

const textEncoder = new TextEncoder();

/** `[kind:u8][idLength:u8][id:utf8][payload]` */
export function encodeBinary(kind, id, payload) {
    const idBytes = textEncoder.encode(String(id));
    if (idBytes.length > 255) throw new Error('frame id too long');
    const bytes = typeof payload === 'string' ? textEncoder.encode(payload) : payload;
    const out = new Uint8Array(2 + idBytes.length + bytes.length);
    out[0] = kind;
    out[1] = idBytes.length;
    out.set(idBytes, 2);
    out.set(bytes, 2 + idBytes.length);
    return out;
}

/** -> {kind, id, data} (data is a view into `bytes`), or null if malformed. */
export function decodeBinary(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (view.length < 2 || view.length < 2 + view[1]) return null;
    const id = new TextDecoder().decode(view.subarray(2, 2 + view[1]));
    return { kind: view[0], id, data: view.subarray(2 + view[1]) };
}

/** Phone-facing paths look like /c/<code>/rest?query. Never log the code. */
const CLIENT_PATH = /^\/c\/([A-Za-z0-9_-]{16,128})(\/.*)?$/;

/** Parse `/c/<code>/rest?query` -> {code, rest} or null. */
export function parseClientPath(pathWithQuery) {
    const m = CLIENT_PATH.exec(pathWithQuery || '');
    if (!m) return null;
    return { code: m[1], rest: m[2] || '/' };
}

export const isTokenHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

const enc = new TextEncoder();

export async function sha256hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function b64encode(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export function b64decode(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function b64urlDecode(s) {
    const p = s.replace(/-/g, '+').replace(/_/g, '/');
    return b64decode(p + '='.repeat((4 - (p.length % 4)) % 4));
}

/** Constant-time string compare (length leaks, content doesn't). */
export function safeEqual(a, b) {
    const x = enc.encode(String(a));
    const y = enc.encode(String(b));
    if (x.length !== y.length) return false;
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
    return diff === 0;
}

/** WebSocket close codes a server may legally send on. */
export function sanitizeCloseCode(code) {
    const n = Number(code);
    if (n === 1000 || (n >= 3000 && n <= 4999)) return n;
    return 1000;
}

// ---------------------------------------------------------------------------
// Signed relay tokens (optional, for running one relay for many users).
//
// An HS256 JWT signed with RELAY_TOKEN_SECRET, audience "alma-relay", with a
// `sub` (the user id) and an optional `exp`. Mint them with any JWT library,
// or with `node scripts/mint-token.mjs <user-id>`.
// ---------------------------------------------------------------------------
export const RELAY_AUDIENCE = 'alma-relay';

/** Returns the token's claims if it is valid, unexpired and for this relay; else null. */
export async function verifyRelayToken(token, secret) {
    try {
        const parts = String(token || '').split('.');
        if (parts.length !== 3) return null;
        const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
        const ok = await crypto.subtle.verify('HMAC', key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
        if (!ok) return null;
        const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
        if (header.alg !== 'HS256') return null;
        const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
        if (claims.aud !== RELAY_AUDIENCE) return null;
        if (typeof claims.exp === 'number' && claims.exp < Math.floor(Date.now() / 1000)) return null;
        if (!claims.sub) return null;
        return claims;
    } catch {
        return null;
    }
}

/**
 * Who may register a desktop (and mint TURN credentials).
 *   RELAY_TOKEN_SECRET set     -> a valid signed relay token is required
 *   RELAY_REGISTRATION_KEY set -> that shared key is required
 *   neither                    -> open relay (fine for personal use: a desktop
 *                                 is only reachable with its 256-bit code)
 * Returns {ok:true, subject} or {ok:false, message, code}.
 */
export async function authorize(env, presented) {
    if (env.RELAY_TOKEN_SECRET) {
        const claims = await verifyRelayToken(presented, env.RELAY_TOKEN_SECRET);
        if (!claims) return { ok: false, message: env.RELAY_TOKEN_MESSAGE || 'A valid relay token is required', reason: 'Relay token required', code: 4401 };
        return { ok: true, subject: String(claims.sub) };
    }
    if (env.RELAY_REGISTRATION_KEY && !safeEqual(presented || '', env.RELAY_REGISTRATION_KEY)) {
        return { ok: false, message: 'Invalid registration key', reason: 'Invalid registration key', code: 4003 };
    }
    return { ok: true, subject: null };
}

// ---------------------------------------------------------------------------
// TURN credentials for the phone<->desktop WebRTC stream (TURN REST API, as
// spoken by coturn's `use-auth-secret`): username "<expiry>:<id>", credential
// = base64(HMAC-SHA1(secret, username)). The relay only mints them; media
// never passes through it. Unset TURN_URLS / TURN_SECRET -> null (404).
// ---------------------------------------------------------------------------
export async function turnCredentials(env, subject) {
    const urls = String(env.TURN_URLS || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    if (urls.length === 0 || !env.TURN_SECRET) return null;
    const ttl = Math.min(86400, Math.max(300, Number(env.TURN_TTL) || 43200));
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    // The id only feeds coturn's per-user quota; it is never the account itself.
    const id = (await sha256hex(String(subject || 'anon'))).slice(0, 12);
    const username = `${expiresAt}:${id}`;
    const key = await crypto.subtle.importKey('raw', enc.encode(env.TURN_SECRET), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(username)));
    return { iceServers: [{ urls, username, credential: b64encode(mac) }], ttl, expiresAt };
}

/** Bearer value of an Authorization header. */
export const bearerOf = header => String(header || '').replace(/^Bearer\s+/i, '').trim();

// ---------------------------------------------------------------------------
// Offline webhook spooling (for POST /hooks/* when the desktop is offline).
// ---------------------------------------------------------------------------
export const WEBHOOK_MAX_BODY = 64 * 1024;
export const WEBHOOK_SPOOL_LIMIT = 100;
export const WEBHOOK_SPOOL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function isWebhookRequest(method, pathname) {
    const p = String(pathname || '').split('?')[0];
    return method === 'POST' && (p === '/hooks' || p.startsWith('/hooks/'));
}

// ---------------------------------------------------------------------------
// Pairing mailboxes: how a new device joins your identity from another
// network. Suzent's `/pair/<id>/<slot>` (enoxian's `enox link`, version 1).
// Each mailbox has three write-once slots; everything in them is sealed by
// the two devices, so the relay only ever holds ciphertext. The adding device
// writes `hello` and `reply`, which need the relay key when the relay is
// gated; the joining device writes `offer`, which needs only an existing
// mailbox. A mailbox lasts two minutes.
// ---------------------------------------------------------------------------
export const PAIR_SLOTS = ['hello', 'offer', 'reply'];
export const PAIR_MAX_SLOT = 64 * 1024;
// The reply carries the identity's roster, which grows with post-quantum
// keys; only the adding device, holding the relay key, writes it.
export const PAIR_MAX_REPLY = 256 * 1024;
export const pairMaxBytes = (slot) => (slot === 'reply' ? PAIR_MAX_REPLY : PAIR_MAX_SLOT);
export const PAIR_TTL_MS = 120_000;
export const PAIR_MAX_BOXES = 1024;
const PAIR_PATH = /^\/pair\/([a-f0-9]{64})\/([a-z]+)$/;

/** `/pair/<id>/<slot>` -> {id, slot} (slot may be unknown) or null. */
export function parsePairPath(pathname) {
    const m = PAIR_PATH.exec(pathname || '');
    return m ? { id: m[1], slot: m[2] } : null;
}

export const pairSlotNeedsKey = slot => slot !== 'offer';

export class PairStore {
    constructor({ ttlMs = PAIR_TTL_MS, maxBoxes = PAIR_MAX_BOXES, now = () => Date.now() } = {}) {
        this.ttlMs = ttlMs;
        this.maxBoxes = maxBoxes;
        this.now = now;
        this.boxes = new Map(); // id -> {expires, slots: Map<slot, Uint8Array>}
    }

    sweep() {
        const now = this.now();
        for (const [id, box] of this.boxes) if (box.expires <= now) this.boxes.delete(id);
    }

    get(id, slot) {
        this.sweep();
        return this.boxes.get(id)?.slots.get(slot) ?? null;
    }

    /** Returns the HTTP status for the write. */
    put(id, slot, bytes) {
        this.sweep();
        let box = this.boxes.get(id);
        if (slot === 'hello' && !box) {
            if (this.boxes.size >= this.maxBoxes) return 503;
            box = { expires: this.now() + this.ttlMs, slots: new Map() };
            this.boxes.set(id, box);
        }
        if (!box || !box.slots.has('hello') && slot !== 'hello') return 404;
        if (box.slots.has(slot)) return 409;
        box.slots.set(slot, bytes);
        return 201;
    }
}

// ---------------------------------------------------------------------------
// Roster boxes: how your devices keep their shared device list in step when
// they never share a network. Suzent's `/roster/<id>` holds one sealed blob
// per identity, overwritten by whichever device changed it last; the id and
// the key that seals it come from a secret only the identity's devices know,
// so the relay sees an opaque id and ciphertext. Reading and writing need the
// relay key (or a relay token). A box nobody touched for 90 days is dropped,
// and a dropped or lost box is simply written again by the next device.
// ---------------------------------------------------------------------------
export const ROSTER_MAX_BYTES = 256 * 1024;
export const ROSTER_TTL_MS = 90 * 24 * 60 * 60 * 1000;
// A relay shared by key: every box counts against one total.
export const ROSTER_MAX_BOXES = 10_000;
// A relay with per-user tokens: each user gets a few boxes.
export const ROSTER_MAX_PER_USER = 4;
export const ROSTER_WRITES_PER_WINDOW = 60;
export const ROSTER_WINDOW_MS = 10 * 60 * 1000;
const ROSTER_PATH = /^\/roster\/([a-f0-9]{64})$/;

/** `/roster/<id>` -> id, or null. */
export function parseRosterPath(pathname) {
    const m = ROSTER_PATH.exec(pathname || '');
    return m ? m[1] : null;
}

/** Boxes kept in memory: the Node relay (lost on restart, then rewritten). */
export class MemoryRosterStorage {
    constructor() {
        this.rows = new Map(); // id -> {bytes, subject, touched}
    }
    get(id) {
        return this.rows.get(id) ?? null;
    }
    set(id, row) {
        this.rows.set(id, row);
    }
    touch(id, touched) {
        const row = this.rows.get(id);
        if (row) row.touched = touched;
    }
    count(subject) {
        if (subject === undefined) return this.rows.size;
        let n = 0;
        for (const row of this.rows.values()) if (row.subject === subject) n++;
        return n;
    }
    expire(before) {
        for (const [id, row] of this.rows) if (row.touched <= before) this.rows.delete(id);
    }
}

export class RosterBoxes {
    constructor(
        storage = new MemoryRosterStorage(),
        {
            ttlMs = ROSTER_TTL_MS,
            maxBoxes = ROSTER_MAX_BOXES,
            maxPerUser = ROSTER_MAX_PER_USER,
            writes = ROSTER_WRITES_PER_WINDOW,
            windowMs = ROSTER_WINDOW_MS,
            now = () => Date.now(),
        } = {}
    ) {
        Object.assign(this, { storage, ttlMs, maxBoxes, maxPerUser, writes, windowMs, now });
        this.windows = new Map(); // client ip -> {start, count}
    }

    sweep() {
        this.storage.expire(this.now() - this.ttlMs);
    }

    /** The box's bytes, or null. A token user sees only their own boxes. */
    get(id, subject = null) {
        this.sweep();
        const row = this.storage.get(id);
        if (!row || row.subject !== subject) return null;
        this.storage.touch(id, this.now());
        return row.bytes;
    }

    /** Returns the HTTP status for the write. */
    put(id, bytes, { subject = null, ip = '' } = {}) {
        this.sweep();
        if (!this.allow(ip)) return 429;
        const row = this.storage.get(id);
        if (row && row.subject !== subject) return 403;
        if (!row) {
            const full = subject === null ? this.storage.count() >= this.maxBoxes : this.storage.count(subject) >= this.maxPerUser;
            if (full) return 507;
        }
        this.storage.set(id, { bytes, subject, touched: this.now() });
        return row ? 200 : 201;
    }

    allow(ip) {
        const now = this.now();
        for (const [key, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(key);
        const w = this.windows.get(ip) ?? { start: now, count: 0 };
        this.windows.set(ip, w);
        return ++w.count <= this.writes;
    }
}

export const ROSTER_ERRORS = {
    403: 'That box belongs to someone else',
    429: 'Too many writes; try again later',
    507: 'This relay has no room for another box',
};
