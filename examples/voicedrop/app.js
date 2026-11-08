// voice drop — async encrypted walkie-talkie over ShareLink.
// Same deterministic-mailbox protocol as deaddrop (roles #A/#B,
// id = sha256(pass|ns|role|n).hex[0:16], SL1 envelope, 3s polling),
// but the payload is a recorded WebM/Opus clip instead of text:
//   JSON { sender, t, mime, audio: base64 }
// Server still sees only an opaque SL1 ciphertext blob.
import { ShareLink } from "../../client/sharelink-client.js";
import { encrypt, decrypt } from "../../client/sharelink-crypto.js";

const ROLE = location.hash.replace(/^#/, "").toUpperCase() === "B" ? "B" : "A";
const PEER = ROLE === "A" ? "B" : "A";
const POLL_MS = 3000, MAX_CLIP_MS = 30000;
const $ = (id) => document.getElementById(id);
const te = new TextEncoder(), td = new TextDecoder();
const hx = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

let share = null, pass = "", ns = "", readN = 0, written = [], burning = false, started = false;
let rec = null, chunks = [], recTimer = null, recStart = 0;

const status = (t) => ($("status").textContent = t);
const deriveId = (role, n) =>
  crypto.subtle.digest("SHA-256", te.encode(`${pass}|${ns}|${role}|${n}`)).then((d) => hx(d).slice(0, 16));
// base64 in 64KB chunks (spread beyond that overflows the stack).
const b64 = (buf) => {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x10000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x10000));
  return btoa(s);
};

function toast(msg) {
  const d = document.createElement("div");
  d.className = "toast"; d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

function addClip(msg) {
  const d = document.createElement("div");
  d.className = "msg " + (msg.sender === ROLE ? "mine" : "theirs");
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = `${msg.sender} · ${msg.t}`;
  const audio = document.createElement("audio");
  audio.controls = true;
  audio.src = "data:" + msg.mime + ";base64," + msg.audio;
  d.appendChild(who);
  d.appendChild(audio);
  $("msgs").appendChild(d);
  $("msgs").scrollTop = $("msgs").scrollHeight;
  if (msg.sender !== ROLE) audio.play().catch(() => {}); // auto-play peer clips (browser may block; manual fallback)
}

function ingest(buf) {
  decrypt(buf, pass)
    .then((plain) => addClip(JSON.parse(td.decode(plain))))
    .catch(() => toast("decryption failed: wrong passphrase"));
}

async function poll() {
  if (burning || !started) return;
  try {
    let k = readN, caught = 0;
    while (caught < 100) {
      const buf = await share.getOrNull(await deriveId(ROLE, k));
      if (buf === null) break;
      ingest(buf);
      k++; caught++;
    }
    readN = k;
    status(`online · role ${ROLE} · channel ${PEER} (${POLL_MS / 1000}s poll)`);
  } catch (e) {
    toast("network error: " + e.message);
  }
  if (!burning) setTimeout(poll, POLL_MS);
}

// tap to start/stop recording; stopping sends (no separate send button —
// walkie-talkie semantics).
async function toggleTalk() {
  if (burning) return;
  if (!rec) { startRec(); return; }
  stopRec();
}

async function startRec() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const clip = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      rec = null; chunks = [];
      $("talk").classList.remove("rec");
      $("talk").textContent = "● TALK (tap to speak, tap again to send)";
      clearInterval(recTimer);
      if (clip.size === 0) { toast("empty recording"); return; }
      sendClip(clip);
    };
    rec.start(250);
    recStart = Date.now();
    $("talk").classList.add("rec");
    $("talk").textContent = "◼ STOP (send)";
    recTimer = setInterval(() => {
      const s = Math.round((Date.now() - recStart) / 1000);
      $("talk").textContent = `◼ ${s}s (tap to send)`;
      if (Date.now() - recStart >= MAX_CLIP_MS) stopRec();
    }, 500);
  } catch (e) {
    toast("microphone unavailable: " + e.message);
  }
}

function stopRec() { if (rec) rec.stop(); }

async function sendClip(clip) {
  const n = written.length;
  try {
    const id = await deriveId(PEER, n);
    const msg = {
      sender: ROLE,
      t: new Date().toISOString().slice(11, 19),
      mime: clip.type || "audio/webm",
      audio: b64(await clip.arrayBuffer()),
    };
    const ct = await encrypt(JSON.stringify(msg), pass);
    const { ownerToken } = await share.put(ct, { id });
    written.push({ id, ownerToken });
    addClip(msg);
    status(`sent -> ${PEER} (${(clip.size / 1024).toFixed(0)} KB, mailbox #${n + 1})`);
    poll();
  } catch (e) {
    toast("send failed: " + e.message);
  }
}

async function burn() {
  if (burning) return;
  burning = true;
  status("burning…");
  await Promise.all(written.slice(0, 200).map(async ({ id, ownerToken }) => {
    try { await share.remove(id, ownerToken); } catch { /* already gone */ }
  }));
  written = [];
  $("msgs").innerHTML = "";
  burning = false;
  status("local clips burned 🔥 (the peer's old clips wait for their BURN / TTL)");
}

function start() {
  if (started) return;
  pass = $("pass").value;
  ns = $("ns").value.trim() || "voicedrop";
  if (!pass) return;
  share = new ShareLink($("base").value.trim(), ns);
  $("talk").onclick = toggleTalk;
  $("burn").onclick = burn;
  started = true;
  status(`online · role ${ROLE} · send this link (#A/#B) + the passphrase to the peer out-of-band`);
  poll();
}

$("pass").addEventListener("change", start);
$("pass").addEventListener("input", start);
if ($("pass").value) start();
