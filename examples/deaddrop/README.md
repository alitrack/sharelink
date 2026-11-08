# Dead Drop — Zero-Knowledge Asynchronous Encrypted Note-Passing

Two people, one agreed passphrase, one short link. No accounts, no server
state, server zero-knowledge — an async encrypted note-passing channel that
runs entirely in the browser.

This is the first showcase of ShareLink's "the backend is an absolutely
blind tape machine, the client defines all format semantics" architecture:
the mailbox IDs, the encryption, and the polling protocol are **all**
derived on the client. The server only ever stores ciphertext it cannot read.

> ⚠️ **Security Warning**: This is a zero-knowledge **architectural demo**.
> It does NOT provide Forward Secrecy (Double Ratchet) or metadata
> obfuscation. Do not use it for high-stake communications.

## Protocol

```
Roles:       #A / #B in the URL (the link IS the identity)
Mailbox:     A's (n+1)th message -> blob id = sha256(pass|ns|B|n).hex[0:16]  (B polls it)
             B's (n+1)th message -> blob id = sha256(pass|ns|A|n).hex[0:16]  (A polls it)
Crypto:      SL1 envelope = AES-GCM-256, PBKDF2-SHA256 310k iters (client/sharelink-crypto.js)
Polling:     GET the derived id every 3s; 404 = peer hasn't sent, 200 = decrypt into the chat
Burn:        BURN ROOM DELETEs each ciphertext this side sent, using the ownerToken
             returned at upload
```

Both sides derive the exact same 16-hex ID from the same
`(passphrase, ns, role, index)` tuple — that is the "deterministic mailbox
chain": no server session, synchronization by hash, not by state.

## Run it

```bash
# 1. start a ShareLink worker (local memory store is fine)
npx wrangler dev --config wrangler.dev.jsonc

# 2. serve this repo statically (examples/ are not Worker assets)
python -m http.server 8099        # from the repo root

# 3. two browsers / private windows:
#    http://127.0.0.1:8099/examples/deaddrop/index.html#A   and   #B
#    type the same passphrase and exchange messages.
```

Note: WebCrypto needs a secure context. `localhost` is exempt and works
directly; anything else needs https.

## Server-side change (the minimal delta this example depends on)

`POST /s/:ns` generates a random id by default. The dead drop needs
**deterministic ids** (both sides independently derive the same address), so
the worker gained one optional request header, `X-ShareLink-Id`: the client
supplies the id and uploading to the same address is an idempotent overwrite
(id validation reuses `ID_RE`, same alphabet as random ids). Omitting the
header behaves exactly as before — purely additive, zero behavior change by
default.

## What it proves

- **Format semantics live in the client**: the same blob service holds SQL
  results, Markdown, game save files — and an encrypted note. Not one line of
  business logic on the server.
- **Zero-knowledge**: Cloudflare only ever sees a `sha256` short id + an
  AES-GCM ciphertext. Even the fact that "two people are talking" is not left
  in server-side metadata.
- **State is externalized to the password**: session state (how far read, what
  each side sent) lives in no server — it lives in the passphrase in both
  people's heads. Forgetting the password is a more thorough burn than the
  button.

## Boundaries (honest disclaimer)

- No forward secrecy: a leaked passphrase = all historical ciphertext leaks.
- Metadata is visible: blob existence, size, and timestamps are observable
  by the server.
- The 3s polling delay is deliberate (kind to the KV free tier), not a
  performance accident.
- Ciphertext the peer sent is protected by the peer's ownerToken, so this
  side can only delete its own sends. BURN keeps the read pointer, so the
  next poll does not re-read the peer's old ciphertext back into the UI —
  the peer's old messages wait for the peer's BURN or the ns TTL to expire.
