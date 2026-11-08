# Voice Drop — Zero-Knowledge Async Encrypted Walkie-Talkie

The audio version of deaddrop: two people agree on a passphrase, record a
clip with `MediaRecorder`, encrypt it into an SL1 envelope, and it rides the
same deterministic mailbox chain. The peer's 3-second poll picks it up and
auto-plays. The polling delay is not a defect — it is the deliberate
"space-comms" feel: both sides talk to each other across the galaxy on radio,
audio burned after reading, the server only ever sees ciphertext.

> ⚠️ Security Warning: zero-knowledge architectural demo. No Forward
> Secrecy, no metadata obfuscation. Do not use for high-stake comms.

## Relation to deaddrop

**Zero protocol changes**: roles (#A/#B), mailbox ID chain
(`sha256(pass|ns|role|n).hex[0:16]`), SL1 envelope (AES-GCM-256 / PBKDF2
310k), 3s polling + catch-up, and BURN all reuse the exact same derivation as
deaddrop via `client/sharelink-crypto.js`. The only difference is the payload:

```
deaddrop:  { sender, t, text }
voicedrop: { sender, t, mime: "audio/webm", audio: base64 }
```

This is ShareLink's architectural compounding in action — **not one line of
business code changed on the server**, and "it holds text" automatically
means "it holds audio, images, game saves". Format semantics are 100%
client-defined.

## Run it

```bash
npx wrangler dev --config wrangler.dev.jsonc          # worker
python -m http.server 8099                            # static, from repo root
# two browser tabs:
#   http://127.0.0.1:8099/examples/voicedrop/index.html#A
#   http://127.0.0.1:8099/examples/voicedrop/index.html#B
# type the same passphrase -> hit TALK to speak -> hit it again to send
# -> the peer's side auto-plays within ~3s
```

The microphone needs a secure context: `localhost` is exempt and works
directly; anything else needs https. Auto-play may be blocked by browser
policy (a play() not triggered by a user gesture) — if blocked, hit play
manually.

## Boundaries

- One clip is capped at 30s (auto-stops); base64 in JSON inflates ~1.33x,
  far under the KV 25MB/blob limit.
- Not real-time: the 3s polling is deliberate (kind to the KV free tier).
- All other boundaries match deaddrop (no forward secrecy / metadata
  visible / the peer's ciphertext waits for the peer's BURN).
