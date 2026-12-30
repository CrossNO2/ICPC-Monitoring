# ICPC Monitoring

A LAN contest supervision workspace for 50–60 student desktops and concurrent proctors. Windows/macOS Electron clients provide a restricted built-in Codeforces browser, visible monitoring status, reconnecting event delivery and consented, on-demand low-frame-rate screen previews. The React dashboard manages rooms, rosters, incidents and the local-projector resolver.

This assists human invigilators. It does not lock down the operating system, inspect browser tabs in external browsers, record keystrokes or terminate programs. External IDEs and compilers remain usable. Allowed application names are policy text. A fixed read-only process-name sample identifies known browser/AI executable basenames; renaming and activity between samples can evade it.

## Local setup

Use Node.js 24.15.0 LTS or a newer supported 24.x release, npm 11.18.0 or newer and Windows or macOS for the desktop. The exact CI runtime is recorded in `.node-version`. Packaging uses upstream node-gyp 13's patched tar integration, which requires this supported Node runtime. npm 11.18 fixes workspace override handling; use the pinned invocation below if your Node distribution bundles an older npm.

```powershell
npx --yes npm@11.18.0 ci
Copy-Item .env.example .env
```

Set `ADMIN_PASSWORD` in `.env` to an organizer-chosen secret. There is no default administrative password. Optionally set server-only `CF_API_KEY` and `CF_API_SECRET` for private contest access. Arrange student access on Codeforces separately. Keep `.env` out of version control.

For a simple Windows run, use two terminals after this setup:

```powershell
# Terminal 1: builds the dashboard and starts its API/server
.\scripts\start-server.cmd
# Terminal 2: starts the student desktop app
.\scripts\start-desktop.cmd
```

Open http://127.0.0.1:4000 for the proctor dashboard and sign in as `admin` with your `.env` password. Enter http://127.0.0.1:4000 as the desktop's server URL. The student account comes from the room roster and uses initial password `123`. The scripts do not generate or print secrets. Stop the server with Ctrl+C. These scripts run the local built dashboard; for development with automatic web refresh use the separate commands below.

The launch scripts preserve the global Node installation. They use `ICPC_NODE_DIR` if set, otherwise an existing local portable runtime at `work/node-runtime/node-v24.15.0-win-x64`, otherwise Node from `PATH`; they reject unsupported versions before launch. The optional portable runtime is development tooling excluded from Git and from student packages.

Run these in separate terminals from the repository root:

```powershell
npm run dev -w apps/server
npm run dev -w apps/web
npm run dev -w apps/desktop
```

Dashboard: http://localhost:5173. Desktop server URL: http://127.0.0.1:4000. Log into the dashboard with `ADMIN_USERNAME` (default `admin`) and the configured password. Create a room with canonical HTTPS Codeforces contest URL, schedule and exact lowercase allowed hosts. Import CSV with header `displayName,username,handle,seat`; optional columns may be blank. Generated usernames are transliterated and numerically suffixed. Explicit duplicates reject the entire import. Initial student password is `123`; distribute account handouts privately. No forced password change is imposed.

The trusted desktop controls authenticate separately from students' own Codeforces website login. A student can update their handle/seat and inspect safe live standings for their assigned room. Students cannot read other rooms or obtain final resolver data. Resolve access/identity mistakes through an organizer; handles are self-reported, not verified by Codeforces OAuth.

## Build and checks

```powershell
npm run typecheck
npm test
npm run build
npm run package -w apps/desktop
```

Desktop artifacts are under `apps/desktop/release`. Windows and macOS CI jobs compile, test and package independently. Builds are unsigned until organizers configure signing. A macOS package build is not physical-device validation of screen permissions, notarization or runtime behavior.

Distribute the packaged portable Windows `.exe` (or the complete `win-unpacked` directory) from `apps/desktop/release` to student machines. Do not copy server `.env`, private data or CF credentials into that distribution. Students enter the organizer's HTTPS LAN server URL; the server and proctor dashboard remain on the organizer machine. macOS installers must be produced on macOS and require the runtime checks described below.

## LAN deployment

Run a **single** Node server process. Do not cluster this JSON-backed deployment. Build the web application, keep the complete workspace and dependencies available, then run `npm run start -w apps/server` from the repository root (or use `npm --prefix <repo> run start -w apps/server`). The server resolves the web directory from its current working directory; the packaged start script sets it explicitly. The server uses `tsx` to execute TypeScript; production installation must include development tooling (`npm ci`, without `--omit=dev`).

Use a dedicated restricted service account. Keep the data directory on a local disk, outside public web roots, and restrict it to that account. On Windows apply an NTFS ACL; POSIX file modes are not Windows ACLs. Configure:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=4000
DATA_DIR=D:/ContestPrivate/data
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<organizer-generated-secret>
ALLOWED_ORIGINS=https://contest.example.org
```

Place Caddy/nginx on the same machine, terminate HTTPS, proxy both HTTP and WebSocket upgrade requests to `127.0.0.1:4000`, and restrict the firewall to the contest LAN. Example Caddyfile, replacing the hostname and certificate paths:

```caddyfile
contest.example.org {
    tls D:/ContestPrivate/cert.pem D:/ContestPrivate/key.pem
    reverse_proxy 127.0.0.1:4000
}
```

Install the issuing CA certificate into the trusted store of every student machine. Configure desktop server URL `https://contest.example.org`. Do not bypass certificate errors. HTTP server URLs are accepted only on loopback during development. `ALLOWED_ORIGINS` must list the exact dashboard/server origins; the desktop WebSocket sends the configured server origin. No wildcard CORS is enabled. Do not expose the Vite development server to the public Internet. The API deliberately does not trust arbitrary forwarded client IP headers; when all traffic comes through one reverse proxy, the global per-IP login cap is 180/minute, enough for one 60-seat wave, while per-username limits still apply.

An organizer using the shared admin account gets an independent session token and per-session audit ID. Tokens expire after 12 hours. Logout revokes that session and closes its sockets. Changing administrator credentials in the environment and restarting revokes existing admin sessions. Keep the service environment and backups private.

## Data, retention and recovery

The durable document is `DATA_DIR/state.json`, schema version 1. Each mutation is cloned, validated at its API boundary, serialized to a unique temporary file, flushed and atomically renamed before the new state is published. One failed import/mutation leaves the published state intact. Filesystem/disk failure is surfaced as an API error. There is no multi-host transaction support. Stop the server before backup to capture a consistent file; copy `state.json` to access-controlled storage. To restore, stop the server, replace that file with a known-good schema-1 backup and restart. Test recovery before the contest. Sessions in backups may be valid until expiration; remove the backup's sessions array during a deliberate all-user sign-out recovery operation. Never edit a live state file.

The server retains the newest 20,000 audit entries, 20,000 alerts and 50,000 monitoring events. Replay deduplication covers the retained event IDs. Review and export incident records privately before exceeding these limits. Screen images are never persisted. Screen status is transient and removed five minutes after expiry. Presence is derived in memory and starts offline after server restart; a heartbeat arrives every 10 seconds and expires after 30 seconds. Desktop offline events are bounded to 1,000 and uploaded in batches of at most 100, with acknowledged IDs removed.

## Screen preview and contest data

At most two screen requests can be pending/active globally, one per student, for 90 seconds. A student sees the request, grants fresh consent and selects a screen. The server accepts JPEGs up to 1280×720, 200 KiB decoded and one frame/second, and forwards them only to the requesting administrator session. Other admin sessions see status without pixels. Disconnect, logout, expiry and capture/stream failures stop the preview. This is a low-frame-rate preview, not full-motion video. Verify Windows and macOS permission behavior on actual contest machines.

Codeforces calls run centrally on a global queue, at least 2.1 seconds apart, with 10-second timeout, bounded retries and pagination (5,000 standings rows and 20,000 submissions). Connected desktops never poll CF directly. Rooms refresh roughly every 15 seconds while authenticated sockets exist, subject to queue capacity. Refreshes overlap safely and share cached results; errors/staleness are shown. During freeze, the server rebuilds every participant class's scores and ranks from complete pre-freeze history and pending-cell booleans; incomplete frozen history fails closed to the last safe snapshot or unavailable. API secrets and raw hidden submissions never enter live payloads. Resolver access requires admin, FINISHED and complete data. Large contests exceeding these bounds need a reviewed capacity increase.

The supplied scoring/resolver engines are reused with provenance in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The supplied source contains no license: public redistribution rights remain unverified.

## Acceptance before an event

Use actual Windows/macOS machines to verify student login, IDE/CPH workflow, Codeforces authentication, redirects/popups/blocked navigation, process-sampling limits, offline queue replay, OS screen permissions, selected screen preview and certificate trust. Run a rehearsal with the actual LAN, roster, 60 desktops and concurrent proctors. Automated 60-client API checks establish application behavior, not a network/device load guarantee. Live private-CF credentials, physical screen permission behavior, signing and platform runtime acceptance require the organizers' environment.
