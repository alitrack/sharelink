// Protocol test for filedrop (no browser needed; runs against a wrangler dev
// worker): chunked round-trip, resumable pull (only missing parts re-fetched),
// per-part + whole-file SHA-256 enforcement, duplicate-safe receive names,
// wrong-passphrase rejection, burn (manifest + parts wiped).
// Run: node examples/test-filedrop-protocol.mjs   (SLBASE to override base URL)
import { ShareLink } from "../client/sharelink-client.js";
import { sendFile, receiveFile, nextName } from "./filedrop/protocol.js";

const BASE = process.env.SLBASE || "http://127.0.0.1:8098";
const assert = (c, l) => { if (!c) { console.error("FAIL", l); process.exit(1); } console.log("PASS", l); };
const eqBytes = (a, b) => {
  const bb = b instanceof Uint8Array ? b : new Uint8Array(b);
  return a.byteLength === bb.byteLength && new Uint8Array(a).every((x, i) => x === bb[i]);
};
const randBytes = (n) => {
  const u8 = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(u8.subarray(i, Math.min(i + 65536, n)));
  return u8;
};

function pseudoFile(bytes, name) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    name,
    size: u8.length,
    type: "application/octet-stream",
    slice: (s, e) => new Blob([u8.subarray(s, e)]),
    arrayBuffer: async () => u8.slice().buffer,
  };
}

// ---------------- 1+2. round-trip: single-part and multi-part ----------------
{
  const NS = "filedrop-test", PASS = "room-pass";
  const A = new ShareLink(BASE, NS), B = new ShareLink(BASE, NS);

  // single small part
  const smallBytes = randBytes(1000);
  const small = pseudoFile(smallBytes, "small.bin");
  await sendFile({ share: A, pass: PASS, ns: NS, owner: "B", fileNo: 0, file: small });
  const r1 = await receiveFile({ share: B, pass: PASS, ns: NS, owner: "B", fileNo: 0, waitAttempts: 2, partRounds: 5, pollMs: 50 });
  assert(eqBytes(r1.data, smallBytes), "filedrop: single-part round-trip byte-identical");
  assert(r1.manifest.name === "small.bin" && r1.manifest.size === 1000, "filedrop: manifest meta preserved");

  // multi-part (chunkSize 64KB, file 150KB -> 3 parts)
  const big = pseudoFile(randBytes(150 * 1024), "big.bin");
  const sent = await sendFile({ share: A, pass: PASS, ns: NS, owner: "B", fileNo: 1, file: big, chunkSize: 64 * 1024 });
  assert(sent.nParts === 3, "filedrop: 150KB @ 64KB chunks = 3 parts");
  const r2 = await receiveFile({ share: B, pass: PASS, ns: NS, owner: "B", fileNo: 1, waitAttempts: 2, partRounds: 5, pollMs: 50 });
  assert(eqBytes(r2.data, await big.arrayBuffer()), "filedrop: multi-part round-trip byte-identical (end-to-end SHA-256 verified)");

  // ---------------- 3. resumable pull: only missing parts re-fetched ----------------
  const NS3 = "filedrop-test-resume";
  const A3 = new ShareLink(BASE, NS3), B3 = new ShareLink(BASE, NS3);
  const f = pseudoFile(randBytes(150 * 1024), "resumable.bin");
  const s3 = await sendFile({ share: A3, pass: PASS, ns: NS3, owner: "B", fileNo: 0, file: f, chunkSize: 64 * 1024 });
  const realGet = B3.getOrNull.bind(B3);
  let flakyHits = 0;
  const targetPart = s3.partIds[1];
  B3.getOrNull = async (id, ns) => {
    if (id === targetPart && flakyHits < 2) { flakyHits++; return null; } // part 1 "not uploaded yet" for 2 rounds
    return realGet(id, ns);
  };
  const counts = new Map();
  B3.getOrNull = ((orig) => async (id, ns) => { counts.set(id, (counts.get(id) || 0) + 1); return orig(id, ns); })(B3.getOrNull.bind(B3));
  const r3 = await receiveFile({ share: B3, pass: PASS, ns: NS3, owner: "B", fileNo: 0, waitAttempts: 2, partRounds: 10, pollMs: 30 });
  assert(eqBytes(r3.data, await f.arrayBuffer()), "filedrop: resume — transfer completes despite late part");
  assert((counts.get(s3.partIds[0]) || 0) === 1, "filedrop: resume — verified part 0 fetched exactly once, not re-fetched");
  assert((counts.get(targetPart) || 0) >= 3, "filedrop: resume — missing part re-polled until it arrives");

  // ---------------- 4. corruption: digest mismatch detected ----------------
  const NS4 = "filedrop-test-corrupt";
  const A4 = new ShareLink(BASE, NS4), B4 = new ShareLink(BASE, NS4);
  const f4 = pseudoFile(randBytes(70 * 1024), "corrupt.bin");
  const s4 = await sendFile({ share: A4, pass: PASS, ns: NS4, owner: "B", fileNo: 0, file: f4, chunkSize: 64 * 1024 });
  // flip one byte of part 1's ciphertext in place (server-side storage corruption)
  const bad = new Uint8Array(await B4.get(s4.partIds[1]));
  bad[bad.length - 1] ^= 0xff;
  await B4.put(bad, { id: s4.partIds[1] });
  let threw = null;
  try {
    await receiveFile({ share: B4, pass: PASS, ns: NS4, owner: "B", fileNo: 0, waitAttempts: 2, partRounds: 3, pollMs: 30 });
  } catch (e) { threw = e; }
  assert(threw && /digest mismatch|missing parts/.test(threw.message), `filedrop: corrupted part detected (${threw?.message?.slice(0, 60)})`);
}

// ---------------- 5. no-clobber receive names ----------------
{
  assert(nextName([], "photo.jpg") === "photo.jpg", "names: first receive keeps name");
  assert(nextName(["photo.jpg"], "photo.jpg") === "photo (1).jpg", "names: first duplicate -> (1)");
  assert(nextName(["photo.jpg", "photo (1).jpg"], "photo.jpg") === "photo (2).jpg", "names: gap-free increment to (2)");
  assert(nextName(["notes"], "notes") === "notes (1)", "names: extensionless file increments too");
  assert(nextName([".hidden"], ".hidden") === ".hidden (1)", "names: dotfile treated as a stem");
  assert(nextName(["a.tar.gz"], "a.tar.gz") === "a.tar (1).gz", "names: multi-ext splits at last dot");
  assert(nextName(["b.txt"], "c.txt") === "c.txt", "names: different name unaffected");
}

// ---------------- 6. wrong passphrase rejected ----------------
{
  const NS6 = "filedrop-test-wrongpass";
  const A6 = new ShareLink(BASE, NS6), B6 = new ShareLink(BASE, NS6);
  const f6 = pseudoFile(randBytes(512), "secret.bin");
  await sendFile({ share: A6, pass: "right-pass", ns: NS6, owner: "B", fileNo: 0, file: f6 });
  let threw = false;
  try {
    await receiveFile({ share: B6, pass: "wrong-pass", ns: NS6, owner: "B", fileNo: 0, waitAttempts: 2, partRounds: 2, pollMs: 30 });
  } catch { threw = true; }
  assert(threw, "filedrop: wrong passphrase throws (GCM), nothing assembled");
}

// ---------------- 7. burn: manifest + parts wiped ----------------
{
  const NS7 = "filedrop-test-burn", PASS7 = "burn-pass";
  const A7 = new ShareLink(BASE, NS7), B7 = new ShareLink(BASE, NS7);
  const f7 = pseudoFile(randBytes(70 * 1024), "burnme.bin");
  const s7 = await sendFile({ share: A7, pass: PASS7, ns: NS7, owner: "B", fileNo: 0, file: f7, chunkSize: 64 * 1024 });
  for (let i = 0; i < s7.partIds.length; i++) await A7.remove(s7.partIds[i], s7.partTokens[i]);
  await A7.remove(s7.manifestId, s7.ownerToken);
  assert((await B7.getOrNull(s7.partIds[0])) === null && (await B7.getOrNull(s7.manifestId)) === null, "filedrop: burn removes manifest + all parts");
}

console.log("ALL PASS");
