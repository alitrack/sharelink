# File Drop

`dead drop` carrying **files** instead of notes: two browsers, one shared
passphrase, files land in the peer's inbox — chunked, SHA-256 verified,
resumable, end-to-end encrypted. Pure frontend; the server stores opaque
ciphertext only.

Open `index.html` as `…/examples/filedrop/index.html#A` in one browser and
`#B` in another, enter the same passphrase, drop a file.

## Protocol (all client-side)

Same deterministic mailbox scheme as `examples/deaddrop/`:

```
manifest id = sha256(pass|ns|PEER|fileNo).hex[0:16]
part i id   = sha256(pass|ns|PEER|fileNo|p|i).hex[0:16]
part blob   = SL1(chunk bytes)                       ctSha256 = SHA-256 of this
manifest    = SL1(JSON {v, kind, name, size, mime, fileSha256, chunkSize,
                        parts: [{i, id, size, ctSha256}]})
```

The manifest is encrypted too — the server never learns filenames or sizes
beyond the per-blob envelope size.

## Engineering points (absorbed from studying QuickDrop-style droppers)

1. **Two-sided SHA-256** — every part carries the digest of its ciphertext
   (catches corrupted storage/transfer of a blob; the receiver re-fetches that
   part instead of assembling garbage), and the assembled file must match the
   whole-plaintext digest before it is accepted.
2. **Duplicate-safe receive names** — `photo.jpg` → `photo (1).jpg` → … The
   name history is local (per role, per namespace), so a re-delivered file
   never collides.
3. **Chunked + resumable** — files are split into 20 MB chunks (fits the KV
   25 MB per-blob limit with SL1 headroom; swap in the R2 adapter for bigger
   chunks). Verified parts are kept; only missing ones are re-fetched.
   Sender ids are deterministic, so retrying an aborted send overwrites the
   same addresses — retry is idempotent by construction.

## Honest boundaries

- **Reload mid-transfer**: received parts live in memory, so a page reload
  re-pulls the file from the slot (parts are still on the server). The
  no-clobber naming turns that into a clean duplicate (`x (1).ext`), never a
  loss — but it is a re-download, not a cross-reload resume.
- **Late parts**: the receiver polls; a part the sender has not uploaded yet
  (mid-retry, or sender offline) is simply re-checked on the next round.
- **Burn** deletes my manifest + parts via ownerTokens collected this session.
  What the peer already received is on their machine (no forward secrecy).
- Browser downloads: the SAVE button names the file `x (1).ext` when the same
  name was already received; the browser itself may still dedupe further.
