# ICPC Monitoring: Requirements

Status: initial working requirements; priorities and estimates require stakeholder validation. The request is to build the ICPC-Monitoring repository for an onsite programming contest, including desktop monitoring, proctor administration, contest browsing, standings and resolver. This document records the scope supplied to the delivery team; it does not represent stakeholder sign-off.

## Business needs and stakeholders

- BN-001: Support fair, manageable onsite contests for 50–60 simultaneous students with human invigilators.
- BN-002: Reduce the work of setting up rooms, accounts, monitoring and incident coordination.
- BN-003: Give organizers useful contest standings and a presentation-ready resolver while respecting freeze rules.
- Students need a usable contest environment, access to their own Codeforces account, and clear monitoring consent. Invigilators need timely alerts and shared incident state. Organizers configure contests and rosters; administrators maintain the system. Stakeholder influence and priorities remain to be validated.

## User stories and acceptance criteria

### US-001: Configure contest rooms
As an organizer, I want to configure a room, contest URL, scheduled time, permitted applications and sites, and roster, so that each contest can be supervised consistently.

- Given a room configuration, when it is saved, then authorized administrators can retrieve and edit the contest URL, schedule, allowlists and roster.
- Given a student assigned to a room, when they sign in, then their session uses that room's configuration.
- Codeforces remains authoritative for the contest; organizers arrange access to Codeforces contests manually.

### US-002: Provision and identify students
As an organizer, I want to provision unique application usernames from a future roster and associate each student with display name, Codeforces handle and seat, so that activity is attributable to a person and location.

- Given a roster, when accounts are provisioned, then generated usernames are unique, with transliteration as the default, and the initial password is `123`.
- Given a student, when their Codeforces handle is supplied through registration, then it is associated with their roster identity and seat.
- Students use their own Codeforces accounts. Do not impose an unapproved forced password change. The shared administrative secret must be configurable and must not be a hardcoded known password.

### US-003: Supervise an authorized desktop session
As an invigilator, I want Windows and macOS students to use their allowed contest tools while reporting monitoring events, so that I can respond to issues without disrupting normal work.

- Given an active student session, when the client is connected, then its presence and heartbeat are visible to administrators.
- Given connection loss, when it occurs, then the system reports the loss and reconnects when possible; events collected offline are queued and submitted after reconnection.
- Support permitted IDEs as applicable to each OS: VS Code with CPH Judge, Code::Blocks, blue and red Dev-C++ icons (exact products and versions pending), Sublime Text and appropriate compilers. Actual capabilities and OS limitations must be reported honestly; no absolute lockdown is promised.

### US-004: Restrict contest navigation
As an organizer, I want the built-in contest browser to prevent navigation outside the configured allowed destinations before content loads, so that invigilators can respond to attempted external access.

- Given an allowed contest destination, when a student navigates to it, then the browser permits it subject to the configured policy.
- Given a prohibited external destination, when navigation is attempted, then it is blocked before loading, the browser returns to the contest, and an alert is emitted to proctors.
- Specify and verify handling of redirects, pop-ups and new windows as part of implementation; avoid claims that other applications or OS features are completely locked down.

### US-005: Coordinate proctor response
As an invigilator, I want multiple concurrent sessions using a shared administrator account and shared alert states, so that staff can coordinate responses.

- Given concurrent administrator sessions, when one changes an alert to acknowledged, in progress or resolved, then the shared state is visible to the others.
- Given an administrator session or alert transition, when the event occurs, then it is recorded in an audit trail.

### US-006: View a student's screen with notice
As an invigilator, I want to request an individual selected or randomly chosen student's screen, so that I can investigate an incident without continuously streaming all 60 desktops.

- Given a screen-share request, when the student sees the explicit notice and grants required OS permission and consent, then an authorized administrator can view the stream.
- Given declined or unavailable permission, when sharing is requested, then the system reports the failure rather than claiming a stream is active.
- Disconnection and stream loss are observable; video and OS permission behavior must reflect actual platform capabilities.

### US-007: Standings and resolver
As an organizer, I want contest standings and a resolver, so that the event can display results and reveal them on a projector.

- Reuse the supplied local cf-itis source for ICPC and IOI scoring, standings, resolver and animation where applicable, preserving attribution and verifying licensing rather than inventing it.
- Given contest data, when the server fetches and caches Codeforces data centrally, then manager secrets remain server-side.
- Given a frozen contest, when standings are broadcast to viewers, then hidden information is sanitized before transmission, not merely hidden in the viewer.
- The initial resolver targets a local projector. Synchronized spectator playback is optional and not committed for this release.

## Traceability

| Story | Business need |
| --- | --- |
| US-001, US-002 | BN-001, BN-002 |
| US-003, US-004, US-005, US-006 | BN-001, BN-002 |
| US-007 | BN-003 |

## Open decisions and validation

- Stakeholders must confirm launch priorities, effort estimates, measurable responsiveness and availability targets, and what constitutes acceptance at 50–60 concurrent students.
- Exact blue/red Dev-C++ products, versions and supported OS/compiler combinations remain to be confirmed.
- Final roster format, account recovery and lifecycle, Codeforces handle verification, seat reassignment and duplicate handling need agreement.
- Confirm allowed domains, redirects and authentication flows, incident escalation and retention periods, network topology and deployment environment, and consent/privacy policy.
- Confirm freeze timing, contest formats and scoring details, source licensing/attribution, and any requirement for synchronized remote spectators.
