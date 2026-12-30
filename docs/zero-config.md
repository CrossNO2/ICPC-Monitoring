# Zero-config deployment architecture

Status: implementation contract for the next release, 2026-12-30. Supplements `architecture.md`; unchanged API, contest isolation, consent, freeze and retention rules remain binding. Decision approved by the coordinating agent: preprovisioned public deployment trust, discovery only as a locator, ordinary password login only after authenticated TLS.

## User experience and deployment boundary

The distributed Windows ZIP contains the portable executable and `deployment.json`, which contains public information only. Launch presents Manager / Student roles and username/password. A single discovered trusted manager is selected automatically; multiple trusted contests require a room/contest-name selection, never an IP address. Manager starts the bundled authoritative server and displays the existing dashboard inside its application window. Student discovers the manager on the same LAN. No Node installation, entered server URL, imported certificate, OS root installation or browser dashboard is required.

This release is provisioned for the current organizer laptop and CASE student machine. Both use the same public deployment identity. ONLY the organizer laptop has the private host identity, stored outside the executable/repository under Electron userData. Selecting Manager on another machine must not silently impersonate this deployment or generate a replacement for its public trust. Show a clear missing-host-identity error and offer a separate Create New Deployment flow with first-admin username/password and an organizer-exported public student package. An arbitrary generic executable cannot authenticate every previously unknown manager automatically. This distribution boundary is deliberate and must appear in release instructions.

The current laptop's deployment identity is provisioned locally before building the public release. Reuse the existing Caddy public CA plus corresponding local private identity if technically straightforward; otherwise generate a NEW private deployment identity in manager userData and build both release roles against its public certificate. Never put a CA key, server key, administrator password, CF secret, session, roster or private state into the public ZIP/source. Existing Caddy files remain untouched. Public deployment metadata is safe to distribute, provided recipients obtain the original ZIP through the organizer or release channel; replacing the executable or manifest is outside the network authentication boundary.

## TLS identity and discovery

`deployment.json` schema:

```ts
interface PublicDeployment {
  version: 1;
  deploymentId: string; // UUID, random when locally provisioned
  displayName: string; // safe public organizer/contest label, no student information
  serverName: string; // stable DNS SAN, e.g. icpc-<deploymentId>.local
  caCertificatePem: string; // PUBLIC certificate, never key material
  caFingerprint256: string; // lowercase hex SHA-256 of certificate DER
}
```

Validate the manifest strictly and bound its size to 64 KiB. Reject key blocks, malformed certificates, mismatching fingerprint, invalid names and unknown schema versions. Public CA fingerprint is an integrity check within the provisioned distribution, not a replacement for secure distribution. Do not accept CA certificates from advertisements, HTTP, HTTPS certificate-error dialogs or login responses.

Manager advertises `_icpc-monitor._tcp.local` via `bonjour-service` with HTTPS port and bounded TXT `{v:'1', deploymentId, name}`. Limit names to 120 characters and total TXT to 1 KiB. An advertisement is UNTRUSTED. Resolve its address only as a socket locator. Clients accept only valid local LAN address candidates, cap candidate count at 32 and parallel TLS probes at 4, apply a three-second probe timeout, expire stale candidates and deduplicate by address/port. Never send username/password to every candidate or probe a login endpoint. Restrict LAN targets and reject public, unspecified, multicast and invalid addresses; loopback is allowed for manager self-connection and explicit development tests. Avoid exposing arbitrary renderer-supplied URLs, DNS names or addresses to main.

Use Node `https.request` and `ws` in Electron main with the manifest CA passed explicitly per connection. Connect to the discovered IP, set `servername` to the provisioned `serverName`, and retain normal chain, validity and `tls.checkServerIdentity(serverName, cert)` verification. Certificate SAN contains the stable serverName; changing DHCP addresses does not change the trust identity. CA is scoped to this deployment's API client, never added to global Node or OS stores. `rejectUnauthorized` stays true. No certificate-error acceptance, trust-all callback or custom signature protocol. Disable redirects. Verify the TLS-protected `GET /api/deployment` returns the configured deploymentId before presenting the candidate as available. The network attacker can disrupt or relay discovery but cannot substitute a TLS endpoint without the private host key.

`GET /api/deployment` is public only over the authenticated HTTPS listener and returns `{version:1,deploymentId,name,setupRequired:boolean}`. It contains no account, roster or session data. Existing `POST /api/auth/login {username,password}` is used only after this trusted connection is established. REST and WSS use exactly the same trust helper. Do not silently fall back to HTTP when discovery or TLS fails. Loopback developer HTTP remains an explicit source-development path, never the packaged LAN path.

Use mDNS discovery first and a bounded UDP broadcast fallback. HTTPS binds `0.0.0.0` with port 0 (OS-assigned, advertised in mDNS/reply); developer port 4000 remains unchanged. Fallback listens on UDP 47832: student sends at most three discovery datagrams in a six-second attempt to each active IPv4 LAN interface broadcast, then waits for Retry rather than scanning subnets. Request is `{v:1,type:'icpc-discover',nonce}` with a fresh random nonce; reply is `{v:1,type:'icpc-manager',nonce,deploymentId,name,httpsPort}` bounded to 1 KiB and sent only to the request source. Manager rate-limits discovery requests, never amplifies to broadcast, and client accepts replies only for its active nonce/window. UDP replies, including the nonce, are UNAUTHENTICATED locators; only the subsequent normally verified pinned-CA TLS connection establishes trust. No custom signatures. Display actionable same-network/firewall guidance with Retry. Windows firewall or macOS Local Network consent may still require the device owner to accept an OS prompt; the application cannot bypass an existing block silently.

Manager uses a private per-deployment identity directory in userData with atomic writes, owner-only filesystem permissions/Windows user ACL inheritance, and no private values in stdout. Generate CA and server certificate using maintained `selfsigned`, explicitly SHA-256, RSA 3072 (or standard P-256), CA basicConstraints/keyCertSign and leaf serverAuth+DNS SAN. Never rely on a SHA-1 default. Persist identity across launches; leaf renewal under the same CA keeps student packages valid. CA rotation requires an organizer-distributed replacement public package. Public metadata never authorizes regenerating a lost private key.

## Bundled host and local migration

Refactor `createApplication` to support a supplied HTTPS listener/transport configuration while preserving the existing test/development HTTP factory. Bundle a dedicated host entry using esbuild into a CJS resource and launch with `utilityProcess.fork` after `app.whenReady`. Electron supplies Node; do not invoke PATH Node, tsx, PowerShell or an external Caddy service in a packaged app. Resolve web/resource paths from explicit options, never process cwd. Bundle existing shared code and JS dependencies; verify dynamic requires and package assets. New runtime dependencies should be `bonjour-service` and `selfsigned` only; esbuild is a build dependency owned centrally.

Exact cross-worker paths: backend emits `apps/server/dist/host/server.cjs`; desktop packages it as `process.resourcesPath/host/server.cjs`, dashboard output `apps/web/dist` as `process.resourcesPath/web`, and public config as `process.resourcesPath/deployment.json` (an adjacent ZIP `deployment.json` may be loaded only through the same strict public-manifest validation and must match any embedded deployment identity). Development resolves explicit repository paths. Backend owns certificate/data operations in server source, including a local provision helper callable from its source CLI; desktop owns locating userData/private paths and invoking that helper through the child. Child `start` receives all absolute paths. Identity creation/import is an explicit local provisioning command, not a renderer-provided arbitrary path operation.

Host/main control travels over Electron message ports, never a public provisioning endpoint. Contract: main sends `{type:'start',config:{dataDir,identityDir,publicDeployment,webDist,port:0}}`; child returns `{type:'ready',httpsPort,deploymentId,setupRequired}` or `{type:'fatal',code,message}` with sanitized messages. Main sends `{type:'provision-admin',requestId,username,password}` only when setupRequired, child responds with `{type:'provisioned',requestId}` or error. Main sends `{type:'stop'}` on exit; child unpublishes discovery, closes listener/sockets and flushes serialized writes before `{type:'stopped'}`. Use a bounded shutdown timeout and stop only this owned child. A single-instance deployment lock prevents two hosts writing the same JSON state. Bind LAN listener explicitly, advertise only after successful startup; stop advertisement on fatal exit. Display server failure/restart status and do not claim connected when the child is dead.

Store initialization must support an already configured administrator without mandatory environment secrets. Fresh data requires a local first-run Create Administrator username/password form; no default admin password. Validate before provisioning and atomically create exactly one admin. Existing scrypt/session contracts remain. Student initial password stays `123`; rate limits remain necessary. Enforce account-wide, source-IP and global bounded login budgets (not merely IP+username); allow the legitimate 60-seat login wave while limiting repeated guessing for one account. Multiple proctor sessions use existing independent sessions/audit IDs. One authoritative host per deployment; joining proctors use the same discovered pinned endpoint through a role option and must not start a competing host.

Migration is a LOCAL developer/provisioner operation, never an arbitrary packaged app directory scan. A dedicated explicit source launch/provisioning option can read known `work/demo-data` and `work/demo-info.json` from this repository only. Copy the existing state with all roster/room IDs intact to a new userData deployment directory, validate it, back up before mutation, clear copied sessions and write a non-secret migration marker only after success. Read the configured administrator secret locally only if needed to initialize/verify migration, never print it or place it in launch arguments/artifacts. Do not alter demo-info or source dataset. The packaged application must not import adjacent attacker-controlled files or read this developer path by default. Preserve CF secrets through local host configuration only; they never enter public deployment metadata or renderer IPC.

## Trusted renderer contracts

Use one packaged executable with role selection. Desktop owns role routing, manager child lifecycle and the narrow preload. The manager dashboard is the built `apps/web` renderer loaded from trusted local resources, with a relative Vite asset base and CSP; no remote contest preload. It uses optional `window.icpcManager` transport. This bridge exposes:

```ts
interface ManagerBridge {
  state(): Promise<{phase:'starting'|'setup'|'login'|'ready'|'error';user?:User;error?:string}>;
  setupAdmin(input:{username:string;password:string}): Promise<{ok:true}>;
  login(input:{username:string;password:string}): Promise<{user:User}>;
  logout(): Promise<{ok:true}>;
  request(input:{method:'GET'|'POST'|'PATCH';path:string;body?:unknown}): Promise<unknown>;
  subscribe(callback:(event:{type:string;data:unknown;at:string})=>void):()=>void;
}
```

Validate sender and input at every IPC boundary. `request` permits only the documented dashboard API path/method combinations and bounded JSON bodies, never absolute URLs, auth headers, filesystem paths or arbitrary network requests. Main authenticates role, owns token and creates REST/WSS; renderer gets user/public records and authorized preview pixels only. No token in renderer, sessionStorage, bridge results or logs. Existing browser-development transport may continue separately. The student bridge changes login input to `{username,password, candidateId?:string}`; discovery state reports only sanitized names and opaque candidate IDs. Candidates resolve only within main's validated discovery cache. Login clears password fields after completion. Proctor joining uses these same trust/login rules and its own main-owned token.

Keep existing student capture consent/limits, CF sandbox navigation restrictions, offline queue identity scoping, external IDE usability and server freeze sanitizer unchanged. No keyboard hooks, OS lockdown or process termination.

## Verification and honest release claims

Required tests cover untrusted mDNS spoof plus fake HTTPS rejection before credential send; valid pinned CA+stable SAN acceptance over IP; wrong CA/SAN/expired rejection for both REST and WSS; no HTTP redirect fallback; manifest rejection; fresh admin local-only setup; preserved imported dataset and sessions revoked; no private files/keys/secrets in artifacts; manager packaged launch without installed Node; host shutdown/restart and single-writer guard; 60 clients and shared proctor sessions; all existing freeze and consent regressions. Inspect packaged bytes/resource manifest, not only source configuration.

Windows must produce a complete portable ZIP containing exe+public manifest, then launch as Manager and Student with temporary test profiles, proving actual login/dashboard/role behavior. Current laptop private profile is prepared separately and never zipped. Test CASE live LAN login separately when device access exists. macOS CI builds source and packages x64/arm64 ZIP/DMG; do not call successful CI packaging physical macOS permission/signing acceptance. Public GitHub publication stays with the coordinating agent after checks.

## Sources checked

- [Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process): bundled Node child process and message-port lifecycle.
- [bonjour-service](https://github.com/onlxltd/bonjour-service): TypeScript mDNS publication/discovery API with explicit error handling.
- [selfsigned](https://github.com/jfromaniello/selfsigned): maintained native-crypto certificate generation, CA signing, SAN extensions; algorithm must be set explicitly.
- [Serenity OPAQUE](https://github.com/serenity-kit/opaque) and [official documentation](https://opaque-auth.com/): evaluated maintained WASM password-authentication option. Not selected: pinned deployment TLS provides the required endpoint authentication without credential schema migration. A publicly known default password cannot independently establish unique organizer identity.
