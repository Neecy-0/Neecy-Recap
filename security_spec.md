# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Identity Anchoring & Ownership**: Every `/users/{userId}` document must have `uid == userId == request.auth.uid`, and every write operation requires `request.auth.token.email_verified == true`.
2. **PII Split Isolation**: Sensitive PII (`email`) is stored exclusively in `/users/{userId}/private/info`, never in `/users/{userId}` or `/users/{userId}/workspaces/{workspaceId}`, and is readable/writable only by `isOwner(userId)`.
3. **Master Gate Parent Integrity**: Subcollection records (`/users/{userId}/private/*`, `/users/{userId}/settings/*`, `/users/{userId}/workspaces/*`) cannot be created or updated unless the parent `/users/{userId}` document exists and matches `uid == request.auth.uid`.
4. **Immutable Ownership & Creation Metadata**: `uid`, `ownerId`, `id`, and `createdAt` can never be mutated after document creation.
5. **Temporal Integrity**: `createdAt` and `updatedAt` must strictly equal `request.time` (server timestamps).
6. **Strict Schema & Volumetric Bounds**: No unknown ("shadow") keys are permitted on `create` or `update`; every string field enforces explicit `.size()` bounds; IDs must match `^[a-zA-Z0-9_\\-]+$` (max 128 chars); workspace `blocks` array is strictly capped at `<= 50` entries.
7. **Zero Blanket Reads / Query Enforcer**: Collection `list` on `/users` and `/users/{userId}/private` and `/users/{userId}/settings` is disabled; `list` on `/users/{userId}/workspaces` strictly evaluates `resource.data.ownerId == request.auth.uid`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Write**: Anonymous/signed-out client attempts `create` on `/users/u1` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts `create` on `/users/u1` -> `PERMISSION_DENIED`.
3. **Cross-User Profile Hijack (Identity Spoofing)**: User `u2` attempts `create` or `get` on `/users/u1` -> `PERMISSION_DENIED`.
4. **PII Leakage Read**: User `u2` attempts `get` on `/users/u1/private/info` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection ("Ghost Field")**: User `u1` attempts `create` on `/users/u1` with `{ uid: "u1", displayName: "A", photoUrl: "", isAdmin: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }` -> `PERMISSION_DENIED`.
6. **Role / Owner Mutation on Update**: User `u1` attempts `update` on `/users/u1/workspaces/ws1` changing `ownerId` to `"u2"` -> `PERMISSION_DENIED`.
7. **Orphaned Subcollection Write**: Verified user `u1` attempts `create` on `/users/u1/workspaces/ws1` before `/users/u1` exists -> `PERMISSION_DENIED`.
8. **ID Poisoning**: User `u1` attempts `create` on `/users/u1/workspaces/bad$id!with*chars` -> `PERMISSION_DENIED`.
9. **Denial-of-Wallet Oversized String**: User `u1` attempts `create` or `update` on `/users/u1/workspaces/ws1` with `name` of 500 characters (`> 120`) -> `PERMISSION_DENIED`.
10. **Client-Forged Timestamp**: User `u1` attempts `create` on `/users/u1/settings/preferences` with `createdAt: Timestamp.fromDate(new Date('2020-01-01'))` instead of `request.time` -> `PERMISSION_DENIED`.
11. **Unbounded Array / Invalid Block Shape**: User `u1` attempts `update` on `/users/u1/workspaces/ws1` with `blocks` containing 51 items (`> 50`) or `blocks[0]` as a primitive string -> `PERMISSION_DENIED`.
12. **Unauthorized Collection Scraping (`list`)**: User `u2` attempts `list` on `/users/u1/workspaces` (or anyone attempts `list` on `/users`) -> `PERMISSION_DENIED`.
