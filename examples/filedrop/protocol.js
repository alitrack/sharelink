// filedrop protocol — deaddrop's deterministic mailboxes carrying files.
// Engineering points absorbed from QuickDrop-style store-and-forward droppers:
//   1. Two-sided SHA-256: per-part ciphertext digest (catches corrupted
//      storage/transfer of a blob) + whole-file plaintext digest (end-to-end),
//      both verified before a file is accepted.
//   2. Duplicate-safe receive names: "photo.jpg", "photo (1).jpg", ... —
//      a re-delivered file never silently overwrites or collides.
//   3. Chunked transfer + resumable pull: files are split into chunks that fit
//      the per-blob store limit (20 MB under the KV 25 MB ceiling); the
//      receiver tracks verified parts and only re-fetches missing ones.
//      Sender ids are deterministic, so an aborted/retried upload overwrites
//      the same address — retry is idempotent by construction.
// Zero-knowledge: every blob on the server is an SL1 envelope, and the
// manifest (filename, sizes, digests) is encrypted too — the server never
// learns filenames or content.
//
// Wire format (per sent file, written into the peer's mailbox):
//   manifest id  = sha256(pass|ns|PEER|fileNo).hex[0:16]
//   part i id    = sha256(pass|ns|PEER|fileNo|p|i).hex[0:16]
//   part blob    = SL1(chunk bytes)                       (ctSha256 = digest of this)
//   manifest     = SL1(JSON {v, kind, name, size, mime, fileSha256, chunkSize, parts:[{i,id,size,ctSha256}]})
import { encrypt, decrypt } from "../../client/sharelink-crypto.js";

export const DEFAULT_CHUNK = 20 * 1024 * 1024; // fits the KV 25 MB per-blob limit with headroom

const te = new TextEncoder();
const td = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sha256hex(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const deriveId = async (seed) => (await sha256hex(te.encode(seed))).slice(0, 16);

// "photo.jpg" + {"photo.jpg"} -> "photo (1).jpg"; next free incrementing name.
export function nextName(existing, name) {
  const set = existing instanceof Set ? existing : new Set(existing);
  if (!set.has(name)) return name;
  let m = name.match(/^(.*?)(\.[^.]+)?$/);
  let stem = m[1], ext = m[2] || "";
  if (stem === "") { stem = name; ext = ""; } // dotfiles stay whole: ".hidden" -> ".hidden (1)"
  for (let n = 1; ; n++) {
    const cand = `${stem} (${n})${ext}`;
    if (!set.has(cand)) return cand;
  }
}

const chunkAt = async (file, i, chunkSize) =>
  (await file.slice(i * chunkSize, (i + 1) * chunkSize).arrayBuffer());

export async function withRetry(fn, attempts = 3, backoffMs = 400) {
  let err;
  for (let a = 1; a <= attempts; a++) {
    try { return await fn(); } catch (e) { err = e; if (a < attempts) await sleep(backoffMs * a); }
  }
  throw err;
}

// Send one file into the owner's mailbox slot `fileNo` (owner = mailbox role,
// i.e. the peer from the sender's perspective). Deterministic ids make a
// re-run of this function safe: every put overwrites the same server-side
// address, so an aborted send can simply be restarted from scratch.
export async function sendFile({ share, pass, ns, owner, fileNo, file, chunkSize = DEFAULT_CHUNK, attempts = 3, onProgress }) {
  const nParts = Math.max(1, Math.ceil(file.size / chunkSize));
  const parts = [], partTokens = [];
  for (let i = 0; i < nParts; i++) {
    const plain = await chunkAt(file, i, chunkSize);
    const id = await deriveId(`${pass}|${ns}|${owner}|${fileNo}|p|${i}`);
    const ct = await encrypt(plain, pass);
    const ctSha256 = await sha256hex(ct);
    const { ownerToken } = await withRetry(() => share.put(ct, { id }), attempts);
    partTokens.push(ownerToken);
    parts.push({ i, id, size: ct.byteLength, ctSha256 });
    onProgress?.(`upload ${i + 1}/${nParts}`);
  }
  const manifest = {
    v: 1,
    kind: "filedrop",
    name: file.name,
    size: file.size,
    mime: file.type || "application/octet-stream",
    fileSha256: await sha256hex(await file.arrayBuffer()),
    chunkSize,
    parts,
  };
  const manifestId = await deriveId(`${pass}|${ns}|${owner}|${fileNo}`);
  const mct = await encrypt(JSON.stringify(manifest), pass);
  const { ownerToken } = await withRetry(() => share.put(mct, { id: manifestId }), attempts);
  onProgress?.("manifest published");
  return { manifestId, ownerToken, partTokens, partIds: parts.map((p) => p.id), nParts };
}

// Receive one file from my mailbox slot `fileNo` (owner = mailbox role, mine).
// Polls until the manifest appears, then pulls parts — already-verified parts
// are kept and only the missing ones are re-fetched on later rounds
// (resumable pull). Throws if a part digest mismatches (corrupt blob —
// re-pulled next round) or the whole file fails the end-to-end digest after
// assembly.
export async function receiveFile({ share, pass, ns, owner, fileNo, waitAttempts = 20, partRounds = 40, pollMs = 1500, onProgress }) {
  const manifestId = await deriveId(`${pass}|${ns}|${owner}|${fileNo}`);
  let raw = null;
  for (let a = 0; a < waitAttempts && !raw; a++) {
    raw = await share.getOrNull(manifestId);
    if (!raw && a < waitAttempts - 1) { onProgress?.(`waiting for manifest (${a + 1})`); await sleep(pollMs); }
  }
  if (!raw) throw new Error("manifest not found");
  const manifest = JSON.parse(td.decode(await decrypt(raw, pass)));
  if (manifest.kind !== "filedrop" || manifest.v !== 1) throw new Error("not a filedrop manifest");

  const have = new Map(); // verified plaintext parts, i -> Uint8Array
  const pending = manifest.parts.map((p) => p.i);
  let lastErr = null;
  for (let round = 0; round < partRounds && pending.length; round++) {
    for (let k = pending.length - 1; k >= 0; k--) {
      const p = manifest.parts.find((x) => x.i === pending[k]);
      const buf = await share.getOrNull(p.id);
      if (!buf) continue; // not uploaded (yet) — sender mid-retry; re-check next round
      if ((await sha256hex(buf)) !== p.ctSha256) {
        lastErr = new Error(`part ${p.i}: digest mismatch (corrupted blob) — re-fetching`);
        continue; // leave pending; the same id is re-fetched next round
      }
      have.set(p.i, new Uint8Array(await decrypt(buf, pass)));
      pending.splice(k, 1);
      onProgress?.(`parts ${have.size}/${manifest.parts.length}`);
    }
    if (pending.length) await sleep(pollMs);
  }
  if (pending.length) throw lastErr || new Error(`incomplete: missing parts ${pending.join(",")}`);

  const out = new Uint8Array(manifest.size);
  let off = 0;
  for (let i = 0; i < manifest.parts.length; i++) {
    out.set(have.get(i), off);
    off += have.get(i).length;
  }
  if (off !== manifest.size) throw new Error(`assembled size mismatch: ${off} != ${manifest.size}`);
  if ((await sha256hex(out)) !== manifest.fileSha256) throw new Error("file digest mismatch — transfer corrupted");
  onProgress?.("verified ✓");
  return { manifest, data: out.buffer };
}
