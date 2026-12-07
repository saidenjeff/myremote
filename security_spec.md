# MyRemote Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Only authenticated, verified administrators (`admins/{uid}` registry or verified bootstrapped admin email) may list or read `/sessions/{sessionId}`, `/session_logs/{logId}`, or other users' `/users/{userId}` documents.
2. Customers cannot list `/sessions`, read any session document, or modify another customer's session.
3. A customer can disconnect their own active session ONLY by proving possession of the 48-character random `sessionToken` via `disconnectProof == existing().sessionToken`.
4. Once `sessions/{sessionId}.status == 'disconnected'`, non-admins can never reopen or mutate the session or publish further signaling messages.
5. Signaling channels under `/sessions/{sessionId}/channels/{channelToken}` require `channelToken == session.sessionToken` (285-bit capability secret) and cannot be listed by customers.
6. Every `/session_logs/{logId}` entry must reference an existing `/sessions/{sessionId}` document; customer log writes must prove `sessionTokenProof == session.sessionToken`.
7. No user may self-assign `role: 'admin'` in `/admins/{uid}` or `/users/{userId}`.
8. All timestamps (`createdAt`, `updatedAt`, `lastLoginAt`) must strictly equal `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Session Scraping (`LIST /sessions`)**: Anonymous client tries to list active sessions -> MUST return `PERMISSION_DENIED`.
2. **Session Hijack Disconnect (`UPDATE /sessions/{id}`)**: Attacker knows `sessionId` and sends `{ status: "disconnected", connectionStatus: "disconnected", disconnectProof: "wrong-token" }` -> MUST return `PERMISSION_DENIED`.
3. **Self-Assigned Admin Escalation (`CREATE /admins/{attackerUid}`)**: Non-admin authenticated user creates `{ uid: attackerUid, email: "attacker@example.com", role: "admin", createdAt: serverTimestamp() }` -> MUST return `PERMISSION_DENIED`.
4. **Email Spoofing (`LIST /sessions` with `email_verified: false`)**: Attacker registers with bootstrapped admin email without verification -> MUST return `PERMISSION_DENIED`.
5. **Shadow Field Injection (`CREATE /sessions/{id}`)**: Customer includes extra ghost field `isVerified: true` -> MUST return `PERMISSION_DENIED`.
6. **Terminal State Resurrection (`UPDATE /sessions/{id}`)**: Customer attempts to change `status: "disconnected"` back to `"active"` -> MUST return `PERMISSION_DENIED`.
7. **ID Poisoning (`CREATE /sessions/a...200chars`)**: Oversized or invalid-character document ID -> MUST return `PERMISSION_DENIED`.
8. **Timestamp Forgery (`CREATE /sessions/{id}`)**: Client supplies backdated `createdAt` not equal to `request.time` -> MUST return `PERMISSION_DENIED`.
9. **Orphaned Session Log (`CREATE /session_logs/{id}`)**: Client logs an event referencing non-existent `sessionId: "MR-DOESNOTEXIST"` -> MUST return `PERMISSION_DENIED`.
10. **PII Leak (`GET /users/{otherUid}`)**: Authenticated non-owner non-admin attempts to read another user's profile -> MUST return `PERMISSION_DENIED`.
11. **Customer Forging Admin Answer (`UPDATE /sessions/{id}/channels/{token}`)**: Customer tries to mutate `answerSdp` or `adminState` -> MUST return `PERMISSION_DENIED`.
12. **Resource Exhaustion / Oversized SDP (`UPDATE /sessions/{id}/channels/{token}`)**: Client sends 500KB string in `offerSdp` -> MUST return `PERMISSION_DENIED`.
