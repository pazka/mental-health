/**
 * One account, one password (box contract rule 9: the owner writes the scrypt hash into the env file
 * with scripts/set-password.sh; no agent ever sees the password). Sessions are random tokens kept in
 * memory: a restart logs out, which is fine for a single user.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
export const COOKIE = "mh_session";

/** "scrypt$N$r$p$salt$hash" (base64), the format scripts/set-password.sh writes. */
export async function hashPassword(password, { N = 32768, r = 8, p = 1 } = {}) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32, { N, r, p, maxmem: 256 * N * r });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password, stored) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored || "");
  if (!m || typeof password !== "string" || !password || password.length > 1024) return false;
  const [N, r, p] = [+m[1], +m[2], +m[3]];
  const want = Buffer.from(m[5], "base64");
  const got = await scryptAsync(password, Buffer.from(m[4], "base64"), want.length, { N, r, p, maxmem: 256 * N * r });
  return timingSafeEqual(got, want);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function createSessions({ hours, now = () => Date.now() }) {
  const sessions = new Map(); // token -> expiry (ms)
  // brute-force brake: from the 5th failure on, logins are refused until a lock ends
  // (5 s, doubling each failure, 15 min at most). A success resets it.
  let failures = 0;
  let lockedUntil = 0;
  return {
    create() {
      const token = randomBytes(32).toString("base64url");
      sessions.set(token, now() + hours * 3600_000);
      return token;
    },
    valid(token) {
      const exp = token && sessions.get(token);
      if (!exp) return false;
      if (exp < now()) {
        sessions.delete(token);
        return false;
      }
      return true;
    },
    destroy(token) {
      sessions.delete(token);
    },
    lockedFor() {
      return Math.max(0, lockedUntil - now());
    },
    failed() {
      failures += 1;
      if (failures >= 5) lockedUntil = now() + Math.min(15 * 60_000, 5000 * 2 ** (failures - 5));
    },
    succeeded() {
      failures = 0;
      lockedUntil = 0;
    },
    cookie(token, secure) {
      return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${hours * 3600}${secure ? "; Secure" : ""}`;
    },
    clearCookie(secure) {
      return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
    },
  };
}
