# ICPC Monitoring

A LAN contest supervision workspace for 50–60 student desktops and concurrent proctors. Windows/macOS Electron clients provide a restricted built-in Codeforces browser, visible monitoring status, reconnecting event delivery and consented, on-demand low-frame-rate screen previews. The React dashboard manages rooms, rosters, incidents and the local-projector resolver.

This assists human invigilators. It does not lock down the operating system, inspect browser tabs in external browsers, record keystrokes or terminate programs. External IDEs and compilers remain usable. Allowed application names are policy text. A fixed read-only process-name sample identifies known browser/AI executable basenames; renaming and activity between samples can evade it.

## Windows release: organizer and students

Download the v0.2.2 Windows ZIP from the release page, extract it fully, and keep the executable and `deployment.json` together in the extracted folder. Do not run the executable from inside the ZIP. This package includes its runtime, server and dashboard: no Node installation, server address or certificate-store changes are needed.

On the prepared organizer laptop, open the executable and choose **Quản lý** (Manager). On first use, create the manager username and password using the two setup fields. Create rooms and import the roster in the dashboard; student accounts start with password `123`. Share credentials privately. Keep the manager application running throughout the contest. Another proctor may use the same manager account to join through trusted discovery.

On each CASE/student Windows machine, extract the same package, join the same reachable LAN, choose **Thí sinh** (Student), and sign in using the account created from the roster. Discovery is automatic. Allow the Windows Firewall prompt if shown; a blocked firewall or isolated Wi-Fi network can prevent discovery. Retry after correcting network access. Windows builds are unsigned. Physical CASE/LAN verification is required before the event.

This release's public deployment identity is paired with a private host identity already provisioned on the current organizer laptop, outside the ZIP and repository. The public package does not enable arbitrary computers to host that deployment. To host a separate deployment on another machine, choose Create New Deployment in the application and export its student ZIP; distribute that new package to its students. Never distribute the private identity, application data or administrator credentials. Obtain the public ZIP from the organizer or the trusted release channel.

The application reconnects after a temporary interruption by rediscovering the trusted manager. Keep the manager running; closing its hosting window asks for confirmation.

## Source development and builds

Use Node.js 24.15.0 or a newer supported 24.x release and npm 11.18.0 or newer. The pinned CI runtime is recorded in `.node-version`.

```powershell
npx --yes npm@11.18.0 ci
npm run typecheck
npm test
npm run build
```

The dashboard browser regression runs after `npm run build`. Install Playwright Chromium with `npx playwright install chromium`, then run `npm run test:e2e`. Set `CHROME_PATH` only when using a separate Chromium-compatible executable.

The Windows packaged cold-start regression creates disposable identities and profiles, exercises setup, login, discovery and recovery, and copies the unpacked build before use:

```powershell
$env:ICPC_QA_UNPACKED = "$(Resolve-Path apps/desktop/release-v0.2.2/win-unpacked)"
npm run test:e2e:packaged
```

Build the unpacked app first with `npm run package -w apps/desktop` and provision a disposable public deployment manifest for test builds. The test skips when neither `ICPC_QA_UNPACKED` nor `ICPC_QA_SOURCE` is set. CI runs it on Windows with its disposable identity.

The optional packaged Electron lifecycle test runs on Windows and requires a fully extracted, unpacked application directory containing `ICPC Monitoring.exe` and `resources`. It copies the application into a temporary fixture and creates separate test identities and profiles; it does not use the organizer profile. Set the path to your actual extracted directory:

```powershell
$env:ICPC_QA_LIFECYCLE = '1'
$env:ICPC_QA_UNPACKED = 'C:\path\to\unpacked-app'
npm run test:e2e:lifecycle
```

The lifecycle test is skipped unless both environment variables are set. The default `npm test` includes the loopback live-capacity integration test; it does not verify a physical LAN.

To build a portable package tied to a deployment, provision a private local identity and export its public manifest before packaging. Run the following only for a new deployment; preserve existing organizer identity and data. The `--user-data` path must be the Electron application userData directory for the intended manager account.

```powershell
npm run provision:deployment -- --user-data "$env:APPDATA/ICPC Monitoring"
npm run package -w apps/desktop
```

The configured build output is `apps/desktop/release-v0.2.2`. For a release, start with a fresh output directory, package, verify the resulting executable, then run `python scripts/package-release.py "apps/desktop/release-v0.2.2/ICPC Monitoring 0.2.2.exe"`. The archive script requires that executable explicitly.

Packaging reads `work/public-deployment.json`; it must match the intended organizer's private identity. CI generates a disposable test identity and includes only its public manifest; CI artifacts are not the current laptop's deployment package. The macOS CI job builds packages from source; no physical macOS runtime, permission, signing or notarization validation is claimed. Windows and macOS binaries are unsigned unless separately configured.

## Legacy manual server deployment (optional)

The earlier standalone Node server and reverse-proxy arrangement remains an optional source deployment, not a requirement for the packaged Windows release. For local development, copy `.env.example` to `.env`, set an organizer-selected `ADMIN_PASSWORD`, build the dashboard, and start the server with `npm run start -w apps/server`. For LAN access, bind the server to loopback behind an HTTPS reverse proxy with a trusted certificate, exact `ALLOWED_ORIGINS`, restricted firewall access, and a private data directory. Legacy clients require a configured server URL and certificate trust; do not bypass certificate errors. Do not expose the Vite development server publicly. Run a single server process; JSON storage is not multi-host transactional.

The trusted desktop controls authenticate separately from students' own Codeforces website login. A student can update their handle/seat and inspect safe live standings for their assigned room. Students cannot read other rooms or obtain final resolver data. Resolve access/identity mistakes through an organizer; handles are self-reported, not verified by Codeforces OAuth.

## Data, retention and recovery

The durable document is `DATA_DIR/state.json`, schema version 1. Each mutation is cloned, validated at its API boundary, serialized to a unique temporary file, flushed and atomically renamed before the new state is published. One failed import/mutation leaves the published state intact. Filesystem/disk failure is surfaced as an API error. There is no multi-host transaction support. Stop the server before backup to capture a consistent file; copy `state.json` to access-controlled storage. To restore, stop the server, replace that file with a known-good schema-1 backup and restart. Test recovery before the contest. Sessions in backups may be valid until expiration; remove the backup's sessions array during a deliberate all-user sign-out recovery operation. Never edit a live state file.

The server retains the newest 20,000 audit entries, 20,000 alerts and 50,000 monitoring events. Replay deduplication covers the retained event IDs. Review and export incident records privately before exceeding these limits. Screen images are never persisted. Screen status is transient and removed five minutes after expiry. Presence is derived in memory and starts offline after server restart; a heartbeat arrives every 10 seconds and expires after 30 seconds. Desktop offline events are bounded to 1,000 and uploaded in batches of at most 100, with acknowledged IDs removed.

## Screen preview and contest data

At most two screen requests can be pending/active globally, one per student, for 90 seconds. A student sees the request, grants fresh consent and selects a screen. The server accepts JPEGs up to 1280×720, 200 KiB decoded and one frame/second, and forwards them only to the requesting administrator session. Other admin sessions see status without pixels. Disconnect, logout, expiry and capture/stream failures stop the preview. This is a low-frame-rate preview, not full-motion video. Verify Windows and macOS permission behavior on actual contest machines.

Codeforces calls run centrally on a global queue, at least 2.1 seconds apart, with 10-second timeout, bounded retries and pagination (5,000 standings rows and 20,000 submissions). Connected desktops never poll CF directly. Rooms refresh roughly every 15 seconds while authenticated sockets exist, subject to queue capacity. Refreshes overlap safely and share cached results; errors/staleness are shown. During freeze, the server rebuilds every participant class's scores and ranks from complete pre-freeze history and pending-cell booleans; incomplete frozen history fails closed to the last safe snapshot or unavailable. API secrets and raw hidden submissions never enter live payloads. Resolver access requires admin, FINISHED and complete data. Large contests exceeding these bounds need a reviewed capacity increase.

The supplied scoring/resolver engines are reused with provenance in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The supplied source contains no license: public redistribution rights remain unverified.

## Acceptance before an event

Use actual Windows/macOS machines to verify student login, IDE/CPH workflow, Codeforces authentication, redirects/popups/blocked navigation, process-sampling limits, offline queue replay, OS screen permissions, selected screen preview and discovery and firewall access. Run a rehearsal with the actual LAN, roster, 60 desktops and concurrent proctors. Automated 60-client API checks establish application behavior, not a network/device load guarantee. Live private-CF credentials, physical screen permission behavior, signing and platform runtime acceptance require the organizers' environment.
