#!/usr/bin/env node
/* Build the published (encrypted) site into _site/.
 *
 *   CLASS_PASSWORD='...' [CLASS_LABEL='Class 27-01'] node scripts/encrypt-site.mjs
 *
 * - Copies only the app shell (pages, styles, app code, icons, pdf.js, tracker).
 * - Encrypts every content script (js/ictl.js ... js/data.js) and every posted PDF with a NEW random
 *   256-bit content key (AES-GCM, random IV per file) -> <path>.enc. Plain copies are NOT published.
 * - Writes key.json: the content key wrapped with a key derived from CLASS_PASSWORD
 *   (PBKDF2-SHA256, 310,000 iterations, random salt). A new password or a rebuild gives a new key,
 *   so an old password can't open files published afterward.
 * Uses only Node's built-in Web Crypto (Node 20+).
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const OUT = path.join(ROOT, "_site");
const PASSWORD = (process.env.CLASS_PASSWORD || "").trim();   // the browser trims what students type, too
const LABEL = (process.env.CLASS_LABEL || "").slice(0, 60);
if (PASSWORD.length < 8) {
  console.error("CLASS_PASSWORD is missing or shorter than 8 characters. Set it in GitHub: Settings > Secrets and variables > Actions.");
  process.exit(1);
}

const SHELL = ["index.html", "manifest.webmanifest", "sw.js", "css/styles.css", "js/boot.js", "js/app.js", "js/art.js",
  "js/ictl-index.js", "assets", "tracker"];
const CONTENT = ["js/ictl.js", "js/cpg.js", "js/adtmc.js", "js/drugref.js", "js/tccc.js", "js/smog.js", "js/fieldcare.js", "js/data.js"];
// PDFs to publish: the public-release ICTLs + the files cleared in docs/PUBLIC_RELEASE.json (all tracked in git).
const cleared = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/PUBLIC_RELEASE.json"), "utf8")).files;
const tracked = execSync("git ls-files 'docs/*.pdf'", { cwd: ROOT }).toString().split("\n").filter(Boolean);
const PDFS = tracked.filter((f) => f.startsWith("docs/ictl/") || cleared.includes(f));

const b64 = (u8) => Buffer.from(u8).toString("base64");
const copy = (rel) => fs.cpSync(path.join(ROOT, rel), path.join(OUT, rel), { recursive: true });

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
SHELL.forEach(copy);
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

const raw = crypto.getRandomValues(new Uint8Array(32));
const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
let bytes = 0;
for (const rel of [...CONTENT, ...PDFS]) {
  const plain = fs.readFileSync(path.join(ROOT, rel));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const dest = path.join(OUT, rel + ".enc");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.concat([Buffer.from(iv), Buffer.from(ct)]));
  bytes += plain.length;
}

const salt = crypto.getRandomValues(new Uint8Array(16)), iterations = 310000;
const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(PASSWORD), "PBKDF2", false, ["deriveKey"]);
const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const iv = crypto.getRandomValues(new Uint8Array(12));
const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, raw));
const keyJson = { v: 1, id: b64(crypto.getRandomValues(new Uint8Array(12))), label: LABEL, salt: b64(salt), iterations,
  iv: b64(iv), wrapped: b64(wrapped), built: new Date().toISOString().slice(0, 10) };
fs.writeFileSync(path.join(OUT, "key.json"), JSON.stringify(keyJson, null, 2) + "\n");

// Safety net: nothing plain from the content list or any PDF may be in the output.
const leaks = [];
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) return walk(p);
  const rel = path.relative(OUT, p);
  if (/\.(pdf|docx?|pptx?|xlsx?)$/i.test(rel) || CONTENT.includes(rel)) leaks.push(rel);
});
walk(OUT);
if (leaks.length) { console.error("Refusing to publish plain content:", leaks); process.exit(1); }

console.log(`Built _site/: ${CONTENT.length} content files + ${PDFS.length} PDFs encrypted (${(bytes / 1e6).toFixed(1)} MB), key id ${keyJson.id}${LABEL ? `, label "${LABEL}"` : ""}.`);
