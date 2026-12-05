/* 68W Sustainment boot loader.
 *
 * Published site (built by scripts/encrypt-site.mjs): content scripts and PDFs exist only as
 * AES-GCM encrypted *.enc files. key.json holds a random content key wrapped with a key derived
 * from the class password (PBKDF2-SHA256). The student enters the class password once per
 * device; the unwrapped content key is remembered until the password (and key) change.
 *
 * Local development (no key.json): the plain scripts load directly.
 */
(function () {
  "use strict";
  const DATA = ["js/ictl.js", "js/cpg.js", "js/adtmc.js", "js/drugref.js", "js/tccc.js", "js/smog.js", "js/fieldcare.js", "js/data.js"];
  const APP = ["js/art.js", "js/app.js"];
  const KEY_STORE = "68w:content-key", KEYINFO_STORE = "68w:key-json";
  const enc = new TextEncoder(), dec = new TextDecoder();
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
  const app = document.getElementById("app");

  const loadSrc = (src) => new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("load " + src));
    document.body.appendChild(s);
  });
  const runCode = (code) => { const s = document.createElement("script"); s.textContent = code; document.body.appendChild(s); };

  async function keyInfo() {
    try {
      const r = await fetch("key.json", { cache: "no-store" });
      if (r.ok) { const k = await r.json(); try { localStorage.setItem(KEYINFO_STORE, JSON.stringify(k)); } catch {} return k; }
      if (r.status === 404) return null;                 // plain (development) build
    } catch {}
    try { return JSON.parse(localStorage.getItem(KEYINFO_STORE) || "null"); } catch { return null; }   // offline
  }

  async function unwrap(info, password) {
    const base = await crypto.subtle.importKey("raw", enc.encode(String(password).trim()), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: unb64(info.salt), iterations: info.iterations, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(info.iv) }, kek, unb64(info.wrapped)));
  }
  const importRaw = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);

  function askPassword(info) {
    const nav = document.querySelector(".bottom-nav"), acts = document.querySelector(".top-actions");
    nav.style.display = "none"; acts.style.display = "none";
    app.innerHTML = `<div class="view"><section class="gate">
        <img class="gate-logo" src="assets/logo-192.png" alt="U.S. Army 68W Medic">
        <p class="eyebrow">Class access</p>
        <h1>Enter the class password</h1>
        <p class="meta">${info.label ? info.label.replace(/[<>&"]/g, "") + " · " : ""}Your instructor will give you the password for this class.</p>
        <form class="gate-form" id="classForm" autocomplete="off">
          <input type="password" name="pw" aria-label="Class password" placeholder="Class password" required autofocus>
          <button class="btn" type="submit">Enter</button>
        </form>
        <p class="err" id="classErr" role="alert"></p>
      </section></div>`;
    return new Promise((resolve) => {
      document.getElementById("classForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = e.target, btn = f.querySelector("button"), err = document.getElementById("classErr");
        btn.disabled = true; err.textContent = "Checking…";
        try {
          const raw = await unwrap(info, new FormData(f).get("pw"));
          try { localStorage.setItem(KEY_STORE, JSON.stringify({ id: info.id, key: b64(raw) })); } catch {}
          nav.style.display = ""; acts.style.display = "";
          resolve(await importRaw(raw));
        } catch (x) {
          if (!x || x.name !== "OperationError") {          // not a wrong password: say what actually went wrong
            err.textContent = "Something went wrong checking the password. Reload the page and try again.";
            btn.disabled = false; return;
          }
          await new Promise((r) => setTimeout(r, 1200));
          err.textContent = "That password isn't right. Check with your instructor.";
          btn.disabled = false; f.reset(); f.pw.focus();
        }
      });
    });
  }

  async function contentKey(info) {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY_STORE) || "null");
      if (saved && saved.id === info.id) return await importRaw(unb64(saved.key));   // same password + key as last time
    } catch {}
    return askPassword(info);
  }

  function needHttps() {
    const https = "https://" + location.host + location.pathname + location.search + location.hash;
    app.innerHTML = `<div class="view"><section class="gate">
        <p class="eyebrow">Secure connection needed</p>
        <h1>Open the secure address</h1>
        <p class="meta">This site only works over a secure (https) connection.</p>
        <p style="margin:18px 0"><a class="btn" href="${https.replace(/"/g, "")}">Go to the secure site</a></p>
        <p class="meta">If that page doesn't open yet, the site's security certificate is still being set up. Try again later.</p>
      </section></div>`;
  }

  async function start() {
    const info = await keyInfo();
    if (info && !(window.isSecureContext && window.crypto && crypto.subtle)) {
      return needHttps();
    }
    if (!info) {                                          // development: plain files
      for (const s of [...DATA, ...APP]) await loadSrc(s);
      return;
    }
    const key = await contentKey(info);
    const decryptBytes = async (path) => {
      const r = await fetch(path + ".enc");
      if (!r.ok) throw new Error(`Couldn't load ${path} (${r.status})`);
      const buf = new Uint8Array(await r.arrayBuffer());
      return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12)));
    };
    window.__68W = { encrypted: true, decryptBytes, lock() { try { localStorage.removeItem(KEY_STORE); } catch {} location.reload(); } };
    app.innerHTML = `<div class="view"><p class="meta" style="text-align:center;margin-top:12vh">Loading…</p></div>`;
    const texts = await Promise.all(DATA.map(async (s) => dec.decode(await decryptBytes(s))));
    texts.forEach(runCode);
    for (const s of APP) await loadSrc(s);
  }

  start().catch((x) => {
    app.innerHTML = `<div class="view"><div class="empty"><h3>The site couldn't load</h3><p>${String(x.message || x).replace(/[<>&]/g, "")}.
      Check your connection and reload. If the class password changed, reload to enter the new one.</p></div></div>`;
    try { localStorage.removeItem(KEY_STORE); } catch {}
  });
})();
