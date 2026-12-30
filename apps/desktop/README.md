# ICPC Monitoring desktop v0.2

One application provides Manager, Joining Proctor and Student roles. Public releases contain the portable Windows executable and a public `deployment.json`. Keep both files together and distribute the original organizer package through a trusted channel.

## Organizer laptop

Choose **Quản lý · Mở máy chủ**. The app starts its bundled HTTPS server using the private identity already provisioned in `%APPDATA%/ICPC Monitoring/deployments/<deploymentId>/identity`. No installed Node, entered server address, browser dashboard or imported system certificate is required. Fresh deployments ask for an administrator username and a password of at least 12 characters. Existing deployments retain their accounts and data. Use the manager dashboard normally after login.

Only the organizer laptop has the private identity for its public package. Choosing Manager on another computer shows a missing-identity error. Do not copy private identity files to students.

Choose **Tạo máy quản lý mới** to create a separate deployment on a new organizer computer. This generates a new private identity outside the executable and then asks for the first administrator account. From the packaged portable manager, use **Xuất gói thí sinh** to save a ZIP containing the unchanged portable executable and this new deployment's public manifest. Give students that new ZIP; packages for a different deployment do not authenticate this new server. Public manifests contain no administrator account, password, roster, session or private key.

## Students and additional proctors

Students choose **Thí sinh**, wait for discovery and sign in using their assigned username and password. Additional proctors choose **Giám thị · Tham gia** and use their administrator account. Joining does not start a competing server. Both roles use the provisioned public CA and stable server name to authenticate discovery candidates before sending credentials.

Discovery uses mDNS and three bounded UDP broadcast queries during a six-second attempt. If no trusted server appears, use the same reachable LAN, ask the organizer to start Manager, check owner-controlled Windows Firewall / macOS Local Network prompts and choose Retry. The application does not add firewall rules, install root certificates or fall back to HTTP. CASE live-device connectivity and macOS permission behavior require separate physical-device verification.

Codeforces runs in its own sandboxed view without the contest preload. Screen previews still require explicit consent and source selection, stop after at most 90 seconds and stop on disconnect/logout. The application does not record keystrokes or terminate other applications. Offline monitoring events remain scoped to the signed-in student and are acknowledged before removal.

## Build and isolated verification

From the repository root, build the shared/server/web workspaces before desktop. `npm run build -w apps/desktop` bundles Electron main and preloads with esbuild, including the runtime public-manifest validator; it does not import repository TypeScript at application launch. Runtime dependencies `ws`, `bonjour-service` and `yazl` remain normal packaged Node dependencies.

`npm run package -w apps/desktop -- --win --config.compression=store` creates `release/win-unpacked` and the Windows portable executable. Extra resources are `host/server.cjs`, `web/` and the public deployment manifest. Provision private host identity separately before the public release; never package userData, `work/`, keys or server state.

`ICPC_PROFILE_DIR` selects a dedicated profile for automated local fixtures. It must not point at the organizer's real profile during setup tests. `test/runtime-zero-config.cjs` exercises source Electron Manager setup/dashboard plus real discovery/student login with a copied temporary identity. `test/runtime-portable-zero-config.cjs` exercises the actual portable launcher without PATH Node, new identity creation, setup/login and public ZIP export with an exact executable checksum. Both remove only their own temporary profiles and stop their own child processes.

The packaged application reads a strictly validated fixed-path `deployment.json` beside the original portable executable, falling back to the embedded resource only when the sidecar is absent. An invalid present sidecar fails closed. This local public configuration is part of the trusted distribution; no discovery packet, renderer argument or network response supplies certificates.
