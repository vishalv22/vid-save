// Generates an RSA-2048 keypair for pinning the Chromium extension ID.
// Private key is written to secrets/extension-key.pem (gitignored; NEVER commit).
// Public key (base64 DER SPKI) is written into extension/manifest.json under "key".
//
// Usage: node scripts/generate-extension-key.mjs

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const PRIVATE_KEY_PATH = path.join(REPO_ROOT, "secrets", "extension-key.pem");
const MANIFEST_PATH = path.join(REPO_ROOT, "extension", "manifest.json");

function computeExtensionId(spkiDerBuffer) {
  const hash = crypto.createHash("sha256").update(spkiDerBuffer).digest("hex");
  const first32 = hash.slice(0, 32);
  let id = "";
  for (const ch of first32) {
    id += String.fromCharCode("a".charCodeAt(0) + parseInt(ch, 16));
  }
  return id;
}

if (fs.existsSync(PRIVATE_KEY_PATH)) {
  const existingPem = fs.readFileSync(PRIVATE_KEY_PATH, "utf8");
  const pubKeyObj = crypto.createPublicKey(existingPem);
  const spkiDer = pubKeyObj.export({ type: "spki", format: "der" });
  const extId = computeExtensionId(spkiDer);
  console.log(`Private key already exists at ${PRIVATE_KEY_PATH} (not overwritten).`);
  console.log(`Extension ID: ${extId}`);
  process.exit(0);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "der" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

fs.mkdirSync(path.dirname(PRIVATE_KEY_PATH), { recursive: true });
fs.writeFileSync(PRIVATE_KEY_PATH, privateKey, { mode: 0o600 });

const base64PublicKey = publicKey.toString("base64");
const extensionId = computeExtensionId(publicKey);

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
manifest.key = base64PublicKey;
fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n", "utf8");

console.log(`Saved private key (DO NOT COMMIT - BACK IT UP): ${PRIVATE_KEY_PATH}`);
console.log(`Updated extension/manifest.json with pinned public key.`);
console.log(`Extension ID: ${extensionId}`);
