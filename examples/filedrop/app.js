// file drop — ShareLink zero-knowledge demo client (deaddrop carrying files).
// Roles #A/#B in the URL hash; the passphrase is the room code.
// Protocol & engineering points (chunking, SHA-256, resume, no-clobber
// naming) live in ./protocol.js — this file is UI wiring only.
import { ShareLink } from "../../client/sharelink-client.js";
import { sendFile, receiveFile, nextName } from "./protocol.js";

const ROLE = location.hash.replace(/^#/, "").toUpperCase() === "B" ? "B" : "A";
const PEER = ROLE === "A" ? "B" : "A";
const POLL_MS = 1500;
const $ = (id) => document.getElementById(id);
const fmt = (n) => (n > 1024 * 1024 ? (n / 1048576).toFixed(1) + " MB" : (n / 1024).toFixed(1) + " KB");

let share = null, pass = "", ns = "", started = false;
// Session state:
let sent = []; // {manifestId, ownerToken, partTokens, name} — for BURN
const namesKey = () => `filedrop:${ns}:${ROLE}:names`;
const readKey = () => `filedrop:${ns}:${ROLE}:read`;
const writtenKey = () => `filedrop:${ns}:${ROLE}:written`;
const receivedNames = () => new Set(JSON.parse(localStorage.getItem(namesKey()) || "[]"));
const readNo = () => Number(localStorage.getItem(readKey()) || 0);
const advanceRead = (n) => localStorage.setItem(readKey(), String(n + 1));
// Sender's file counter must survive reloads: a fresh session restarting at
// slot 0 would silently overwrite a slot the peer already consumed.
const nextFileNo = () => Number(localStorage.getItem(writtenKey()) || 0);
const advanceWritten = (n) => localStorage.setItem(writtenKey(), String(n + 1));

const status = (t) => ($("status").textContent = t);

function toast(msg) {
  const d = document.createElement("div");
  d.className = "toast";
  d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

function itemRow(list, title, meta) {
  const d = document.createElement("div");
  d.className = "item in";
  d.textContent = title;
  const m = document.createElement("span");
  m.className = "meta";
  m.textContent = meta;
  d.appendChild(m);
  $(list).prepend(d);
  return m;
}

// ---- send ----
async function send(file) {
  const fileNo = nextFileNo();
  const meta = itemRow("out", file.name, `${fmt(file.size)} · hashing…`);
  try {
    const r = await sendFile({ share, pass, ns, owner: PEER, fileNo, file, onProgress: (t) => (meta.textContent = t) });
    sent.push(r);
    advanceWritten(fileNo);
    meta.textContent = `sent → ${PEER} · ${fmt(file.size)} · SHA-256 ✓ · ${r.nParts} part(s)`;
    meta.parentElement.classList.remove("in");
    $("burn").disabled = false;
  } catch (e) {
    meta.textContent = `send failed: ${e.message} (drop the file again to retry — ids are idempotent)`;
  }
  status(`online · role ${ROLE} · waiting for ${PEER}`);
}

// ---- receive (auto-poll like deaddrop) ----
let receiving = false;
async function poll() {
  if (!started) return;
  if (!receiving) {
    receiving = true;
    try {
      const n = readNo();
      const meta = itemRow("in", `${PEER} slot #${n}`, `polling…`);
      const r = await receiveFile({
        share, pass, ns, owner: ROLE, fileNo: n, waitAttempts: 1, partRounds: 40, pollMs: POLL_MS,
        onProgress: (t) => (meta.textContent = t),
      });
      // No-clobber naming: the increment survives reloads, so a re-delivered
      // file (mid-transfer reload re-pulls the same slot) lands as "x (1).ext".
      const displayName = nextName(receivedNames(), r.manifest.name);
      localStorage.setItem(namesKey(), JSON.stringify([...receivedNames(), displayName]));
      advanceRead(n);
      meta.parentElement.classList.remove("in");
      meta.textContent = `${fmt(r.manifest.size)} · SHA-256 ✓ (file + per-part)`;
      meta.parentElement.firstChild.textContent = displayName;
      const save = document.createElement("button");
      save.textContent = "SAVE";
      save.style.cssText = "padding:2px 8px;font-size:11px;margin-left:8px";
      save.onclick = () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([r.data], { type: r.manifest.mime }));
        a.download = displayName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      };
      meta.parentElement.appendChild(save);
    } catch (e) {
      document.getElementById("in").querySelector(".item")?.remove();
      if (!/manifest not found/.test(e.message)) {
        // Digest mismatch or incomplete parts: do NOT advance the read
        // pointer — the next poll re-pulls only the missing/bad parts.
        toast(e.message);
      }
    }
    receiving = false;
  }
  status(`online · role ${ROLE} · waiting for ${PEER} (${POLL_MS / 1000}s poll)`);
  setTimeout(poll, POLL_MS);
}

// ---- burn (my sends only, same boundary as deaddrop) ----
async function burn() {
  status("burning…");
  for (const s of sent) {
    for (let i = 0; i < s.partIds.length; i++) {
      try { await share.remove(s.partIds[i], s.partTokens[i]); } catch { /* already gone */ }
    }
    try { await share.remove(s.manifestId, s.ownerToken); } catch { /* already gone */ }
  }
  sent = [];
  $("burn").disabled = true;
  $("out").innerHTML = "";
  status("my sends burned 🔥 (manifest + parts DELETEd; what the peer already received is on their machine)");
}

function start() {
  if (started) return;
  pass = $("pass").value;
  ns = ($("ns").value.trim() || "filedrop").toLowerCase();
  if (!pass) return;
  share = new ShareLink($("base").value.trim(), ns);
  started = true;
  status(`online · role ${ROLE} · send this link (#A/#B) + the passphrase to the peer out-of-band`);
  poll();
}

// ---- wiring ----
const drop = $("drop"), fileInput = $("file");
drop.onclick = () => fileInput.click();
fileInput.onchange = () => fileInput.files[0] && send(fileInput.files[0]);
["dragover", "dragenter"].forEach((ev) =>
  drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); })
);
["dragleave", "drop"].forEach((ev) =>
  drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); })
);
drop.addEventListener("drop", (e) => e.dataTransfer.files[0] && send(e.dataTransfer.files[0]));
$("burn").onclick = burn;
$("pass").addEventListener("change", start);
$("pass").addEventListener("input", start);
if ($("pass").value) start();
