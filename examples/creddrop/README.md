# Credential Drop — Burn-After-Reading Credential Vault

Where it beats Yopass: ShareLink is a **blob** service, not a text service —
SSL certificates, SSH private keys, kubeconfigs, any binary (≤1MB) all fit.
The client AES-GCM-encrypts with a passphrase and uploads; the short link
carries the ownerToken in its `#tok=` URL hash (client-side only — never a
query param, never in the server-logged URL). The receiver decrypts, reads,
then hits "burn" and the worker verifies the ownerToken hash and wipes the
KV copy entirely.

> ⚠️ Security Warning: the link IS access; the passphrase must travel a
> separate channel. No Forward Secrecy. Burn-after-reading depends on the
> receiver actively clicking (or the ns TTL expiring).

## Flow

```
sender                          server (zero-knowledge)             receiver
file + pass --SL1 encrypt--> POST /s/creddrop --> GET link
                <-- {id, ownerToken} --
short link + #tok=ownerToken --(any channel)-->  passphrase + link
                                              decrypt OK, preview / download
                                              burn --> DELETE ?token=...
                                                   404 (wiped)
```

- Overwrite/delete both go through ownerToken SHA-256 hash checks (the server
  only ever sees the hash).
- Wrong passphrase on the receiver side -> GCM auth tag fails, the UI says
  "wrong password", the server is unaware.
- File vs text: a printable-ASCII heuristic decides — text goes to the
  preview box, binary becomes a download.

## Run it

```bash
npx wrangler dev --config wrangler.dev.jsonc
python -m http.server 8099    # from the repo root
# self-test in one browser:
#   1. pack a .pem / private-key text + passphrase -> copy the short link
#   2. in the receiver card paste link + passphrase -> decrypt -> burn
#   3. paste the same link again -> "link not found (possibly burned)"
```

## Boundaries

- The 1MB cap is a conservative demo value (KV holds 25MB/blob, but
  base64/envelope inflation plus free-tier quota).
- The token lives in the URL hash: don't truncate the hash when copying the
  link — without it the receiver can read but not burn, and the server copy
  waits for the TTL (demo ns default is 1 year; in production give `creddrop`
  a short TTL via the per-ns override in `src/worker.js` `NAMESPACE_CONFIG`).
