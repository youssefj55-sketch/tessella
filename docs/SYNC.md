# Syncing a vault

Sync keeps a vault identical across several devices. It is free,
end-to-end encrypted and requires no account:

- **through a server** that you host yourself (binary, .deb package or Docker image);
- **directly on the local network**, from device to device, with no server at all;
- or both at once.

The protocol details are in ADR 0017.

## What anyone other than you sees

Each device encrypts everything before sending anything, with a key derived from a
passphrase that never leaves the device (Argon2id, then XChaCha20-Poly1305).

| | The server | A local network peer without the passphrase | A device of the vault |
|---|---|---|---|
| Note contents | no | no | yes |
| File and folder names | no | no | yes |
| Passphrase | no | no | no (only the derived key) |
| Number of entries, their size, the time of uploads | yes | yes, if it queries the device | yes |

The server keeps only the public key that verifies requests: it has no secret to
lose. A peer that does not know the passphrase can neither read nor write. The
hidden folders of the vault (`.git`, `.obsidian`, `.trash`…) are never synced.

**If the passphrase is lost, the notes stay on your devices, but no one
can add a new device any more.** Keep it in a password manager.

## Setting up

### First device

**Sync** panel (left sidebar, or the status bar indicator) →
**Set up sync for this vault**:

- **Name of this device**: it appears in conflict copies and in the history.
- **Passphrase**: a passphrase of 24 random characters is suggested (about
  119 bits). You can replace it; 12 characters minimum.
- **Server address** (optional): its address, for example `notes.exemple.org`. Without a server,
  sync goes through the local network only.
- **Invite code of the server**: asked for if the server requires it (`TESSELLA_INVITE`).
- **Sync with this vault's devices on the local network**: checked by default.

### Further devices

On the first device, the panel shows a **join code** (`TSL1-…`) with a
Copy button. It contains the vault identifier, the key derivation parameters,
the public key and the server address, **but not the passphrase**: it can go
through an unencrypted channel.

On the new device, open the folder that will receive the vault (empty or already filled),
then **Join a vault from another device**: paste the code and type the passphrase. A wrong
passphrase is refused before any notes are exchanged.

From the command line (headless machine, script):

```sh
tessella sync code ~/Notes                       # sur un appareil déjà synchronisé
TESSELLA_PASSPHRASE='…' tessella sync join ~/Notes --code TSL1-…
tessella sync now ~/Notes                        # un cycle, avec son compte rendu
tessella sync now ~/Notes --lan 5                # en cherchant aussi des pairs 5 s
tessella sync status ~/Notes
```

## When sync runs

When a synced vault is open: at startup, 3 seconds after each
change, at a regular interval (every minute by default; 5, 15 or 60 min to choose from) and on
request (**Sync now**, or the command of the same name). The status
bar indicator shows the state: up to date, in progress, error.

## Conflicts and data loss

Sync never loses text:

- two devices edit the same note: the two changes are **merged** line
  by line when they do not overlap;
- they overlap: the other device's version is kept alongside, as
  `Note (conflict appareil a1b2c3).md`, and the panel lists these copies;
- one device deletes a note that the other edits: **the edit wins**, the
  note comes back;
- each version written by sync goes into the note's history, as does
  the local version it replaces ("avant synchro" (before sync)), and can be restored in one click;
- **guard against mass deletions**: a cycle that would delete more than half
  of the vault (20 files or more) stops without changing anything and the panel asks for
  confirmation (`--allow-mass-delete` on the command line). An unmounted disk or a
  folder emptied by mistake therefore does not spread.

A rename is a deletion followed by a creation.

## Local network

Each device that turns it on serves its own encrypted log and announces itself over mDNS
(`_tessella._tcp`) with a tag derived from the vault key: devices of other
vaults ignore it. The traffic is plain HTTP, which is enough, since everything is encrypted
and each request is signed. The firewall must let through mDNS (UDP 5353) and a
TCP port chosen at random by the application.

## Hosting a server

The server decrypts nothing and needs only disk space: about the size of the
vault once compressed, plus the history (the log is not purged for now).

### Ubuntu package

```sh
sudo apt install ./tessella-sync-server_0.1.0_amd64.deb
sudo install -d -m 0750 /etc/tessella-sync
echo 'TESSELLA_INVITE=un-code-que-vous-choisissez' | sudo tee /etc/tessella-sync/env >/dev/null
sudo systemctl enable --now tessella-sync-server
```

The service listens on `127.0.0.1:8080`, runs under a dynamic user without
privileges, and keeps its data in `/var/lib/tessella-sync`. Put an HTTPS proxy
in front of it (Caddy, nginx). `man tessella-sync-server` details the options.

### Docker

`packaging/sync-server/` contains a `Dockerfile` (image of about 120 MB, non-root
user, health check) and a `compose.yaml` with Caddy, which obtains an HTTPS
certificate on its own:

```sh
cd packaging/sync-server
echo 'TESSELLA_INVITE=un-code-que-vous-choisissez' > .env
# remplacez notes.example.org par votre domaine dans Caddyfile
docker compose up -d
```

### Without an invite

Without `TESSELLA_INVITE`, anyone who reaches the server can create a vault on it (without
being able to read the others). The server says so at startup. On the Internet, set an
invite.

## Measured performance

`tessella-bench sync VAULT`: a server and two devices in the same process, on
the same machine (Linux container, local disk). Figures from `bench-results/sync-*.json`.

| Notes | First upload | First download | Cycle with no change | One change to the other device | Log | Memory (server + 2 devices) |
|---|---|---|---|---|---|---|
| 1,000 | 0.12 s | 1.0 s | 6 ms | 59 ms | 2.2 MB | 28 MB |
| 10,000 | 1.5 s | 11.9 s | 40 ms | 85 ms | 22 MB | 127 MB |
| 100,000 | 11.8 s | 62.7 s | 312 ms | 620 ms | 223 MB | 344 MB |

The first download is the slowest: each note is written atomically and
forced to disk (`fsync`), so that a power cut never leaves a note
half written. The time of key derivation (Argon2id, about 0.15 s) is paid
only once per device.
