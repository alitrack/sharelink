// dead drop — ShareLink zero-knowledge demo client.
// Protocol (all client-side; server stores opaque ciphertext only):
//   Roles:      URL hash #A / #B
//   Mailbox:    A's nth message -> blob id sha256(pass|ns|B|n).hex[0:16]  (B reads)
//               B's nth message -> blob id sha256(pass|ns|A|n).hex[0:16]  (A reads)
//   Each blob:  SL1 envelope (AES-GCM-256, PBKDF2-SHA256, client/sharelink-crypto.js)
//   State:      readN (next index to poll), written[] ({id, ownerToken} for burn)
import { ShareLink } from "../../client/sharelink-client.js";
import { encrypt, decrypt } from "../../client/sharelink-crypto.js";

const ROLE = location.hash.replace(/^#/, "").toUpperCase() === "B" ? "B" : "A";
const PEER = ROLE === "A" ? "B" : "A";
const POLL_MS = 3000;
const $ = (id) => document.getElementById(id);
const te = new TextEncoder(), td = new TextDecoder();
const hx = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

let share = null, pass = "", ns = "", readN = 0, written = [], burning = false, started = false;

const status = (t) => ($("status").textContent = t);
const deriveId = (role, n) =>
  crypto.subtle.digest("SHA-256", te.encode(`${pass}|${ns}|${role}|${n}`)).then((d) => hx(d).slice(0, 16));

function toast(msg) {
  const d = document.createElement("div");
  d.className = "toast";
  d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

function addMsg(msg) {
  const d = document.createElement("div");
  d.className = "msg " + (msg.sender === ROLE ? "mine" : "theirs");
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = `${msg.sender} · ${msg.t}`;
  d.appendChild(who);
  d.appendChild(document.createTextNode(msg.text));
  $("msgs").appendChild(d);
  $("msgs").scrollTop = $("msgs").scrollHeight;
}

function ingest(buf) {
  decrypt(buf, pass)
    .then((plain) => addMsg(JSON.parse(td.decode(plain))))
    .catch(() => toast("decryption failed: wrong passphrase"));
}

// Poll my mailbox: read one message, or catch up a run of consecutive ones.
async function poll() {
  if (burning || !started) return;
  try {
    let k = readN, caught = 0;
    while (caught < 100) {
      const buf = await share.getOrNull(await deriveId(ROLE, k));
      if (buf === null) break;
      ingest(buf);
      k++;
      caught++;
    }
    readN = k;
    status(`online · role ${ROLE} · waiting for ${PEER} (${POLL_MS / 1000}s poll)`);
  } catch (e) {
    toast("network error: " + e.message);
  }
  if (!burning) setTimeout(poll, POLL_MS);
}

async function send() {
  const text = $("text").value.trim();
  if (!text || burning) return;
  const n = written.length;
  try {
    const id = await deriveId(PEER, n); // my (n+1)th -> write into the peer's mailbox
    const msg = { sender: ROLE, t: new Date().toISOString().slice(11, 19), text };
    const ct = await encrypt(JSON.stringify(msg), pass);
    const { ownerToken } = await share.put(ct, { id });
    written.push({ id, ownerToken });
    addMsg(msg);
    $("text").value = "";
    status(`sent -> ${PEER} (mailbox #${n + 1})`);
    poll();
  } catch (e) {
    toast("send failed: " + e.message);
  }
}

// Burn: delete everything we hold owner tokens for (my sends).
// Peer's messages live in ids we can read but not delete (their tokens) —
// they expire with the ns TTL; we wipe local state on both ends when both burn.
async function burn() {
  if (burning) return;
  burning = true;
  status("burning…");
  const jobs = written.slice(0, 200).map(async ({ id, ownerToken }) => {
    try {
      await share.remove(id, ownerToken);
    } catch {
      /* already gone */
    }
  });
  await Promise.all(jobs);
  written = [];
  // Keep readN (the read pointer): the next poll resumes from here, so the
  // peer's old ciphertext is not re-read back into the UI. Ciphertext the
  // peer sent is protected by the peer's ownerToken — we can't delete it;
  // it waits for the peer's BURN or the ns TTL (see README "Boundaries").
  $("msgs").innerHTML = "";
  $("text").value = "";
  burning = false;
  status("local history burned 🔥 (my sends DELETEd; the peer's old ciphertext waits for their BURN / TTL)");
}

function start() {
  if (started) return;
  pass = $("pass").value;
  ns = $("ns").value.trim() || "deaddrop";
  if (!pass) return;
  share = new ShareLink($("base").value.trim(), ns);
  $("send").onclick = send;
  $("burn").onclick = burn;
  $("text").onkeydown = (e) => e.key === "Enter" && send();
  started = true;
  status(`online · role ${ROLE} · send this link (#A/#B) + the passphrase to the peer out-of-band`);
  poll();
}

$("pass").addEventListener("change", start);
$("pass").addEventListener("input", start);
if ($("pass").value) start();
