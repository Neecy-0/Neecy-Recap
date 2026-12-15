/**
 * Phase 0 TDD Security Specification Runner for Neecap Music Firestore Rules.
 * Covers all 12 "Dirty Dozen" adversarial payloads verifying PERMISSION_DENIED.
 * Designed for execution against Firebase Emulator Suite (@firebase/rules-unit-testing).
 */

export interface DirtyDozenTestCase {
  id: number;
  name: string;
  actorUid: string | null;
  emailVerified: boolean;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated profile create',
    actorUid: null,
    emailVerified: false,
    operation: 'create',
    path: 'users/u1',
    payload: { uid: 'u1', displayName: 'Anon' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified email profile create',
    actorUid: 'u1',
    emailVerified: false,
    operation: 'create',
    path: 'users/u1',
    payload: { uid: 'u1', displayName: 'Unverified', photoUrl: '' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-user profile hijack',
    actorUid: 'u2',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1',
    payload: { uid: 'u1', displayName: 'Attacker', photoUrl: '' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'PII cross-user read on private/info',
    actorUid: 'u2',
    emailVerified: true,
    operation: 'get',
    path: 'users/u1/private/info',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow field injection (isAdmin: true)',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1',
    payload: { uid: 'u1', displayName: 'User One', photoUrl: '', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Workspace ownerId mutation on update',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'update',
    path: 'users/u1/workspaces/ws1',
    payload: { ownerId: 'u2' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Orphaned workspace create without parent /users/u1',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1/workspaces/ws_orphan',
    payload: { id: 'ws_orphan', ownerId: 'u1', name: 'Orphan', version: 1, blocks: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Document ID poisoning with illegal characters',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1/workspaces/bad$id!chars',
    payload: { id: 'bad$id!chars', ownerId: 'u1', name: 'Bad ID', version: 1, blocks: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Oversized string payload (> 120 chars workspace name)',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1/workspaces/ws1',
    payload: { id: 'ws1', ownerId: 'u1', name: 'X'.repeat(500), version: 1, blocks: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Client-forged timestamp (non-serverTimestamp)',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'create',
    path: 'users/u1/settings/preferences',
    payload: {
      ownerId: 'u1',
      theme: 'dark',
      listenbrainzUsername: 'rob',
      autoEnrichOnSync: true,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Unbounded blocks array (> 50 items) or invalid block type',
    actorUid: 'u1',
    emailVerified: true,
    operation: 'update',
    path: 'users/u1/workspaces/ws1',
    payload: { blocks: ['not-a-map'] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-user workspace collection list scraping',
    actorUid: 'u2',
    emailVerified: true,
    operation: 'list',
    path: 'users/u1/workspaces',
    expected: 'PERMISSION_DENIED',
  },
];
