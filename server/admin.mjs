// Launch admin: log in ONCE (scrypt hash from env), then edit the public config with no password per change.
// Session = HMAC-signed cookie (HttpOnly, Secure, SameSite=Strict), 12 h. Login is rate-limited per IP.
// Env: ADMIN_HASH = "scrypt$<saltHex>$<hashHex>" (scripts/admin-password.mjs writes it), SESSION_SECRET (hex).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SESSION_HOURS = 12;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX = 8;

export const DEFAULT_CONFIG = {
  ca: "",
  buyUrl: "",
  x: "https://x.com/canariumxyz",
  github: "https://github.com/canariumxyz/canarium",
  chart: "",
  flags: { buyLive: false, holderPerk: false },
};

/** Validate an admin edit. Returns { ok, value } or { ok: false, error }. */
export function validateConfig(input, current) {
  const next = { ...current, flags: { ...current.flags } };
  const url = (v) => v === "" || (/^https:\/\/[^\s"'<>]{3,300}$/.test(v));
  for (const k of ["buyUrl", "x", "github", "chart"]) {
    if (input[k] === undefined) continue;
    const v = String(input[k]).trim();
    if (!url(v)) return { ok: false, error: `${k} must be empty or an https:// URL` };
    next[k] = v;
  }
  if (input.ca !== undefined) {
    const v = String(input.ca).trim();
    if (v !== "" && !/^0x[0-9a-fA-F]{40}$/.test(v)) return { ok: false, error: "ca must be empty or a 0x address" };
    next.ca = v;
  }
  if (input.flags && typeof input.flags === "object") {
    for (const k of Object.keys(DEFAULT_CONFIG.flags)) if (input.flags[k] !== undefined) next.flags[k] = Boolean(input.flags[k]);
  }
  return { ok: true, value: next };
}

export function createAdmin({ dataDir, env = process.env }) {
  const file = path.join(dataDir, "config.json");
  const read = () => (fs.existsSync(file) ? { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(file, "utf8")) } : { ...DEFAULT_CONFIG });
  const secret = Buffer.from(env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"), "hex");
  const hash = env.ADMIN_HASH || "";
  const attempts = new Map();

  function verifyPassword(pw) {
    const [kind, saltHex, hashHex] = hash.split("$");
    if (kind !== "scrypt" || !saltHex || !hashHex || typeof pw !== "string" || pw.length > 200) return false;
    const got = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 32, { N: 16384, r: 8, p: 1 });
    const want = Buffer.from(hashHex, "hex");
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  const sign = (payload) => crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  function issue() {
    const payload = `admin.${Date.now() + SESSION_HOURS * 3600_000}.${crypto.randomBytes(8).toString("hex")}`;
    return `${payload}.${sign(payload)}`;
  }
  function valid(cookieHeader = "") {
    const m = /(?:^|;\s*)cn_admin=([^;]+)/.exec(cookieHeader);
    if (!m) return false;
    const parts = m[1].split(".");
    if (parts.length !== 4) return false;
    const payload = parts.slice(0, 3).join(".");
    const sig = Buffer.from(parts[3]);
    const want = Buffer.from(sign(payload));
    if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return false;
    return Number(parts[1]) > Date.now();
  }
  function limited(ip) {
    const now = Date.now();
    const list = (attempts.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
    attempts.set(ip, list);
    return list.length >= LOGIN_MAX;
  }

  const cookie = (v, maxAge) => `cn_admin=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

  return {
    read,
    configured: () => Boolean(hash),
    valid,
    /** POST /api/admin/login {password} */
    login(ip, password) {
      if (!hash) return { status: 503, body: { ok: false, error: "admin is not configured (ADMIN_HASH missing)" } };
      if (limited(ip)) return { status: 429, body: { ok: false, error: "too many attempts, wait 15 minutes" } };
      if (!verifyPassword(password)) {
        attempts.get(ip).push(Date.now());
        return { status: 401, body: { ok: false, error: "wrong password" } };
      }
      attempts.delete(ip);
      return { status: 200, body: { ok: true }, setCookie: cookie(issue(), SESSION_HOURS * 3600) };
    },
    logout: () => ({ status: 200, body: { ok: true }, setCookie: cookie("", 0) }),
    /** POST /api/admin/config (session required) */
    update(cookieHeader, input) {
      if (!valid(cookieHeader)) return { status: 401, body: { ok: false, error: "log in first" } };
      const r = validateConfig(input || {}, read());
      if (!r.ok) return { status: 400, body: { ok: false, error: r.error } };
      fs.writeFileSync(file, JSON.stringify(r.value, null, 2));
      return { status: 200, body: { ok: true, data: r.value } };
    },
  };
}
