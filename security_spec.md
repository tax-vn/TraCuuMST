# TraCuuMST Pro — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every document under `/users/{userId}`, `/users/{userId}/settings/{settingId}`, `/users/{userId}/mstCache/{mstId}`, `/users/{userId}/sessions/{sessionId}`, and `/users/{userId}/sessions/{sessionId}/rows/{rowId}` is readable and writable **exclusively** by the verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. **Master Gate Parent Existence**: No `settings`, `mstCache`, or `sessions` document may be created or updated unless `/users/{userId}` exists. No `rows` document may be created unless its parent `/users/{userId}/sessions/{sessionId}` exists and has `ownerId == request.auth.uid`.
3. **Immutable Ownership & Timestamps**: `uid`, `ownerId`, `sessionId`, and `createdAt` can never be mutated after creation. Every `createdAt` (on create) and `updatedAt` (on create/update) must equal `request.time`.
4. **No Unbounded Arrays / Strict Schema Keys**: Zero arrays exist in any entity; session rows live in a dedicated subcollection. Every write enforces `hasAll` + `hasOnly` (create) and `affectedKeys().hasOnly(...)` (update) plus `.size()` limits on every string.
5. **Terminal State Locking**: Once a `LookupSession` transitions to `status == 'archived'`, subsequent client updates are strictly denied.
6. **ID Poisoning Guard**: Every single-document path variable (`userId`, `settingId`, `mstId`, `sessionId`, `rowId`) must pass `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, length <= 128).
7. **Zero Client-Delegated List Queries**: Every `allow list` explicitly checks `resource.data.ownerId == request.auth.uid` (and `request.auth.uid == userId`).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create `/users/u1` -> `PERMISSION_DENIED`.
2. **Cross-User Profile Read (PII/Ownership Leak)**: Authenticated user `u2` attempts `get` on `/users/u1` or `/users/u1/settings/default` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Create**: User `u1` attempts to create `/users/u1/mstCache/0313091206` with `{ ownerId: "u2", ... }` -> `PERMISSION_DENIED`.
4. **Shadow / Ghost Field Injection**: User `u1` attempts to create `/users/u1/settings/default` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Path ID Poisoning**: User `u1` attempts to write `/users/u1/mstCache/invalid$id!with/../../chars` or a 200-char ID -> `PERMISSION_DENIED`.
6. **Client-Forged Timestamp**: User `u1` creates `/users/u1/sessions/s1` with a client-fabricated `createdAt` != `request.time` -> `PERMISSION_DENIED`.
7. **Immutable Field Tampering (`createdAt` / `ownerId`)**: User `u1` updates `/users/u1/mstCache/0313091206` changing `createdAt` or `ownerId` -> `PERMISSION_DENIED`.
8. **Orphaned Subcollection Write (Master Gate Bypass)**: User `u1` creates `/users/u1/sessions/nonexistent/rows/r1` when parent session `nonexistent` does not exist -> `PERMISSION_DENIED`.
9. **Value Poisoning on Update**: User `u1` updates `/users/u1/settings/default` setting `workerUrl` to a 500-char string (exceeding `maxLength: 300`) or `provider: "invalid_source"` -> `PERMISSION_DENIED`.
10. **Terminal State Bypass**: User `u1` attempts to update `/users/u1/sessions/s1` after `existing().status == 'archived'` -> `PERMISSION_DENIED`.
11. **Session Row Cross-Session Injection**: User `u1` creates `/users/u1/sessions/s1/rows/r1` with `sessionId: "s2"` (mismatched with path `s1`) -> `PERMISSION_DENIED`.
12. **Unscoped List Scraping**: User `u2` attempts `list` on `/users/u1/sessions` or `/users/u1/mstCache` -> `PERMISSION_DENIED`.
13. **Public Directory Unauthenticated Write**: Anonymous guest attempts `create` or `update` on `/publicMstDirectory/0313091206` -> `PERMISSION_DENIED`.
14. **Public Directory Fake/Demo Source Injection**: Verified user attempts to write `source: "DEMO"` or inject private `email`/`phone` into `/publicMstDirectory/0313091206` -> `PERMISSION_DENIED`.
15. **Public Directory Non-Admin Delete**: Verified non-admin user attempts `delete` on `/publicMstDirectory/0313091206` -> `PERMISSION_DENIED` (delete restricted strictly to primary admin `thongbao.khaithue@gmail.com`).
16. **Access Request Self-Approval**: Verified user `user@gmail.com` attempts `create` or `update` on `/accessRequests/user@gmail.com` with `status: "APPROVED"` -> `PERMISSION_DENIED`.
17. **Access Request Cross-User Scraping**: Verified non-admin user attempts `list` on `/accessRequests` or `get` on `/accessRequests/other@gmail.com` -> `PERMISSION_DENIED`.
18. **Access Request Non-Atomic Approval**: Primary admin updates `/accessRequests/user@gmail.com` to `status: "APPROVED"` without ensuring `/memberPermissions/user@gmail.com` exists in the same transaction/batch -> `PERMISSION_DENIED`.

