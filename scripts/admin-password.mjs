// Create the admin password once: writes ADMIN-PASSWORD.txt (plain, local only) and .env (ADMIN_HASH + SESSION_SECRET).
// The server reads .env at start. Re-run to rotate (old sessions die because the secret changes).
import crypto from "node:crypto";
import fs from "node:fs";
const pw = crypto.randomBytes(15).toString("base64url");
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
fs.writeFileSync("ADMIN-PASSWORD.txt", `Canarium admin (/admin), local copy only. Never commit or share.\npassword: ${pw}\n`);
fs.writeFileSync(".env", `ADMIN_HASH=scrypt$${salt.toString("hex")}$${hash.toString("hex")}\nSESSION_SECRET=${crypto.randomBytes(32).toString("hex")}\n`);
console.log("wrote ADMIN-PASSWORD.txt and .env");
