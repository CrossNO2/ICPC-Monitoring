# Initial implementation architecture

Status: implementation contract, 2026-12-30. Scope is the onsite deployment in requirements US-001 through US-007. One LAN server supports 50–60 desktop students and concurrent shared-account proctors. The system assists human supervision; it cannot secure the whole operating system.

## Decisions and ownership

Use npm workspaces, TypeScript, Express, Zod, ws, React/Vite and Electron. Server owns root package.json, lockfile, tsconfig, packages/shared, apps/server, deployment instructions and CI. Desktop owns apps/desktop. Frontend owns apps/web and its assets. No worker edits another worker's files without coordination. Shared types are exported from @icpc/shared. Server worker creates them first. Web port is 5173, API port 4000. Vite proxies /api and /ws to API. Production API serves apps/web/dist. Desktop has its own bundled trusted renderer, never reuses the remotely loaded contest page as its control UI.

Persistence is a versioned JSON document with atomic temporary-file rename and serialized writes, rather than native SQLite: the first deployment is a single server process with modest mutation volume, and avoiding native ABI dependencies simplifies Windows deployment. A mutation validates and writes the complete new state before publishing events. The repository abstraction permits later SQLite migration. No clustered workers. Document file resides under DATA_DIR, excluded from Git. Backups require access restrictions and contain personal data.

## Common contracts

All IDs are UUID strings, all times are ISO UTC strings except heartbeat numeric measurements, array listing results are plain arrays. All REST JSON success bodies are direct values, not {data:...} wrappers. Failures are {error:{code:string,message:string}}, with 400 validation, 401 unauthenticated, 403 wrong role, 404 missing, 409 conflict/capacity and 429 throttling. Authenticated routes use Authorization: Bearer TOKEN. JSON bodies are bounded (1 MiB ordinary; 300 KiB frame). Unknown role claims supplied by clients are ignored.

Canonical records:

```ts
type Role = 'admin' | 'student';
type AlertStatus = 'open' | 'acknowledged' | 'in_progress' | 'resolved';
interface User { id:string; role:Role; username:string; displayName:string; roomId?:string; handle?:string; seat?:string }
interface Room { id:string; name:string; contestUrl:string; startAt:string; endAt:string; allowedHosts:string[]; allowedApps:string[]; createdAt:string }
interface Presence { studentId:string; online:boolean; lastSeenAt:string|null; platform?:string; appVersion?:string; capabilities?:string[] }
interface Student extends User { presence:Presence }
interface MonitoringEvent { id:string; kind:string; at:string; details:Record<string,unknown> }
interface Alert { id:string; studentId:string; roomId:string; kind:string; details:Record<string,unknown>; status:AlertStatus; createdAt:string; updatedAt:string; updatedBy?:string }
interface ScreenRequest { id:string; studentId:string; requestedBy:string; status:'pending'|'active'|'declined'|'failed'|'stopped'|'expired'; createdAt:string; expiresAt:string; reason?:string }
interface ScreenFrame { requestId:string; studentId:string; capturedAt:string; jpeg:string }
```

User responses NEVER include password hashes, session token digests or CF credentials. Presence is derived from server heartbeat timestamps and expires offline after 30 seconds. LastSeenAt may persist; online never persists as true across server restart.

## Exact HTTP surface

Paths below are prefixed /api. Only /health and /auth/login are public. Admin routes require admin role; student routes require student role and derive studentId from token. GET /auth/me serves both roles.

| Method/path | Request | Success | Role |
| --- | --- | --- | --- |
| GET /health | — | {ok:true} | public |
| POST /auth/login | {username,password} | {token,user:User} | public |
| GET /auth/me | — | User | either |
| POST /auth/logout | — | {ok:true} | either |
| GET /rooms | — | Room[] | admin |
| POST /rooms | Room minus id,createdAt | Room | admin |
| PATCH /rooms/:id | partial editable Room fields | Room | admin |
| POST /rooms/:id/roster | {students:[{displayName,username?,handle?,seat?}]} | {students:User[],initialPassword:'123'} | admin |
| GET /students?roomId= | — | Student[] | admin |
| GET /alerts?roomId= | — | Alert[] | admin |
| PATCH /alerts/:id | {status:AlertStatus} | Alert | admin |
| GET /audit | — | Array<{id,at,actorId,action,targetId?,details}> | admin |
| GET /student/config | — | {user:User,room:Room} | student |
| PATCH /student/profile | {handle?,seat?} | User | student |
| POST /student/heartbeat | {platform,appVersion,capabilities:string[]} | {ok:true,serverTime:string} | student |
| POST /student/events | {events:MonitoringEvent[]} | {acceptedIds:string[]} | student |
| POST /screen/requests | {studentId} | ScreenRequest | admin |
| GET /screen/requests | — | ScreenRequest[] scoped to role | either |
| POST /screen/:id/respond | {accepted:boolean,reason?:string} | ScreenRequest | target student |
| POST /screen/:id/frame | {capturedAt,jpeg} | {ok:true} | target student |
| POST /screen/:id/stop | {reason?:string} | ScreenRequest | requester admin or target student |
| GET /rooms/:id/standings | — | {snapshot:ScoreboardSnapshot|null,updatedAt:string|null,error?:string} | admin or assigned student |
| POST /rooms/:id/standings/refresh | — | same as GET | admin |
| GET /rooms/:id/resolver | — | {frozen:ScoreboardSnapshot,final:ScoreboardSnapshot} | admin |

Roster import is atomic, max 500 rows, Unicode transliteration including Vietnamese đ, deterministic numeric suffixes for generated collisions, explicit duplicate usernames rejected, default password `123` only for student accounts. UI accepts CSV with header displayName,username,handle,seat and converts to this JSON. Never return stored passwords. Room URLs allow only https://codeforces.com/contest/N, /gym/N or /group/CODE/contest/N. AllowedHosts are exact lowercase hostnames; reject wildcard, userinfo and nonstandard ports.

Admin account comes from ADMIN_USERNAME (default admin) and mandatory ADMIN_PASSWORD; fail startup if unset outside explicit development/test. Passwords use salted scrypt. Random 32-byte tokens are stored as digests with absolute expiry and revocation. Multiple admin sessions are independent. Web keeps its token in sessionStorage; desktop keeps token in main-process memory, with safeStorage optional for persisted login. Login rate limits are server enforced. CORS is same-origin in production, explicit dev origin only. No wildcard credential origins. WebSocket validates Origin against configured origins (desktop main sends configured trusted Origin) and must authenticate within 5 seconds; max message 16 KiB. Tokens must never appear in query strings/logs. Logout closes authenticated sockets. Audit all admin logins/logout and alert transitions with individual session ID even though username is shared.

## WebSocket protocol

Connect /ws then send exactly {type:'auth',token}. Server replies {type:'ready',data:{userId,role},at}. Thereafter clients send no state mutations over WS; REST is authoritative. Envelope is {type:string,data:unknown,at:string}. Admins receive room.updated (Room), student.updated (Student), alert.updated (Alert), screen.updated (ScreenRequest), screen.frame (ScreenFrame, requester only), standings.updated ({roomId,updatedAt}). Target student receives room.updated and screen.requested (ScreenRequest), screen.updated. On reconnect clients refetch REST snapshots: events are notifications, not durable replay. Client reconnect uses bounded exponential delay with jitter. WebSocket server pings and closes dead peers. Student heartbeats POST every 10 seconds even if WS disconnected. Offline event queue persists in Electron userData, bounded to 1000 events, sends batches <=100; dedupe key is studentId+event.id, acknowledged IDs only are removed. Queue drops emit a summary event.

## On-demand screen relay

Initial implementation uses real desktopCapturer screen thumbnails, JPEG <=1280x720 at <=1 fps, <=200 KiB decoded per frame. This is an explicitly labeled low-frame-rate screen preview. Server caps two pending/active requests globally, one per student, 90-second expiry, one frame/second and max 200 KiB decoded. It only forwards the newest frame to the requesting authenticated admin; congested WS peers drop frames instead of buffering. No image retention or logs. Student receives a visible request, grants or declines, chooses screen if multiple, sees an active notice with Stop button. Capture begins only after fresh consent for that request. macOS screen permission denial, empty sources, capture errors and stream timeout set failed/expired and are visible to admin. Disconnect/logout stops capture; timeout server and client independently. Screen lists expose status but no pixels to other proctors. No requests to offline student. Random selection is a frontend choice among currently online room students followed by the same endpoint.

## Electron trust and observation boundaries

Use WebContentsView for contest content: nodeIntegration:false, contextIsolation:true, sandbox:true, no preload and separate persistent CF partition. Local trusted renderer has a narrow contextBridge with sender verification. All network calls/tokens/capture/queue live in main. Disable webview tag and arbitrary IPC arguments, no renderer-supplied filesystem paths or shell commands. Attach will-navigate, will-redirect, window-open denial and session webRequest onBeforeRequest navigation checks before loadURL. Exact URL parsing rejects https://codeforces.com.evil, userinfo, non-HTTPS, file/data/javascript, custom ports; restrict all frame navigations and remote permissions, block downloads unless explicitly allowed. Subresources may require configured static hosts, but those do not become navigation hosts automatically. Allowed popups can navigate the existing contest view after validation; never call shell.openExternal on remote URLs. CSP on local renderer. F12/devtools policy is a convenience, not enforcement.

Report real app focus/blur, navigation blocks, client lifecycle and capture capability. A read-only executable-name inventory runs every 15 seconds using fixed tasklist.exe arguments on Windows and /bin/ps arguments on macOS. It reports detected/cleared transitions only for exact known browser and AI desktop executable basenames; room allowedApps may exclude exact case-insensitive basenames. Inventory failure is shown as unavailable. This is incomplete observation, not enforcement: renamed, unknown, embedded and remote tools may be missed; no processes are terminated. AllowedApps is also proctor policy text shown in UI; external IDE access remains usable. CPH operates in external VS Code using contest URLs copied by student; no custom URI shell launch. No keylogging, filesystem scans, OS interception or blanket process termination. Windows runtime and macOS build are distinct validation claims.

## Codeforces and resolver boundary

Server owns copied scoringEngine, zeroLeakGuard, resolverEngine, diffEngine, format helpers and cfApi/scoreboard types under packages/shared/src/cf; frontend imports them instead of independently forking engines. Preserve supplied source provenance in THIRD_PARTY_NOTICES.md. Source has no LICENSE file in provided directory: private supplied-source adaptation is requested, but unrestricted redistribution is unverified and must be documented.

Server alone signs Codeforces requests using CF_API_KEY/CF_API_SECRET environment variables; no key input/storage in web. Single global request queue with >=2100ms between API requests, 10s timeout, backoff on 429/failure, central room cache and overlapping refresh deduplication. Periodic polling roughly every 15 seconds while clients connected, caches remain visible with stale/error label. Never poll per desktop. Parse IDs rather than fetch arbitrary user URLs; call fixed https://codeforces.com/api endpoints only. Bound standings/submission pagination and report incomplete data instead of inventing results.

Construct frozen live snapshots on the SERVER from pre-freeze submissions and pending-cell booleans. Never send raw post-freeze submissions, hidden points/verdicts, final rank or manager unfreeze data via live endpoint/event. During freeze an incomplete history must fail closed (last known safe frozen snapshot or unavailable), rather than derive from post-freeze totals. Exclude all participant classes' post-freeze information from live serialization, including unofficial rows. Finished resolver route requires admin, CF FINISHED and complete final data; it can return frozen+final snapshots to this trusted projector. Normal live endpoint stays sanitized even for admins. Frontend adapts supplied resolver model construction/useResolver choreography and standings table; it must never call original cfClient/cfSigner/browser credential storage. Synchronized remote spectators are deferred.

## Persistent schema

Root {version:1,rooms:Room[],users:StoredUser[],sessions:Session[],alerts:Alert[],audit:AuditEntry[],events:StoredEvent[]} with StoredUser extending User by passwordHash, Session {id,userId,tokenHash,createdAt,expiresAt}, StoredEvent {studentId,event}. Bound audit/event retention and document defaults. Unique username and student+event.id enforced in service mutation. Foreign keys are validated for room/student relationships. Room deletion is deferred to avoid accidental cascade. Screen state, pixels, WS connections and CF secrets never persist. Save alerts, roster and session revocations before broadcasting.

## Deployment and acceptance

Single Node process behind Caddy/nginx with HTTPS LAN hostname and certificate trusted on each student machine. WSS uses same origin. Bind 127.0.0.1 behind proxy or explicit LAN bind; firewall to contest LAN; do not use certificate-error bypasses. .env.example contains placeholders only. Document backup/restore and certificate installation. Desktop server URL is entered by organizer/student, accepts HTTP only for loopback development and HTTPS otherwise.

Required checks: npm install; npm run typecheck; npm test; npm run build; npm run package -w apps/desktop on Windows and macOS CI. API integration test covers 60 clients, auth rejection, duplicate roster/import rollback, room persistence, event replay dedupe, offline expiry, concurrent alert acknowledgement broadcast/audit, screenshot ownership/consent/caps, and actual serialized freeze leakage fixtures. Desktop policy unit tests cover redirects, subframes, popup and deceptive hostnames. Manual Windows run verifies student login/profile, IDE workflow, CF login/navigation blocks, reconnect replay and real consented screen preview. macOS workflow compilation/package is not evidence of runtime screen permission or codesigning; physical macOS runtime acceptance remains explicit if unavailable.

