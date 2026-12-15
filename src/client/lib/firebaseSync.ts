import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { WorkspaceBlock, WorkspaceConfig } from '../../shared/types.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX: 128,
  DISPLAY_NAME_MAX: 80,
  PHOTO_URL_MAX: 500,
  EMAIL_MAX: 254,
  THEME_VALUES: ['light', 'dark', 'system'] as const,
  USERNAME_MAX: 80,
  WORKSPACE_NAME_MAX: 120,
  PRESET_MAX: 32,
  COLOR_MAX: 32,
  BLOCKS_MAX: 50,
  BLOCK_TITLE_MAX: 200,
  BLOCK_TEXT_MAX: 5000,
};

export interface CloudSettingsDoc {
  theme: 'light' | 'dark' | 'system';
  listenbrainzUsername: string;
  autoEnrichOnSync: boolean;
}

function sanitizeId(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, BLUEPRINT_LIMITS.ID_MAX);
  return cleaned.length > 0 && BLUEPRINT_LIMITS.ID_PATTERN.test(cleaned) ? cleaned : fallback;
}

function clampString(val: string | null | undefined, max: number, fallback = ''): string {
  const base = typeof val === 'string' ? val.trim() : fallback;
  return base.slice(0, max);
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function sanitizeCanvasForCloud(canvas: WorkspaceConfig['canvas']): WorkspaceConfig['canvas'] {
  const result: WorkspaceConfig['canvas'] = {
    width: Math.max(100, Math.min(10000, Math.round(Number(canvas.width) || 1200))),
    height: Math.max(100, Math.min(10000, Math.round(Number(canvas.height) || 820))),
    preset: clampString(canvas.preset, BLUEPRINT_LIMITS.PRESET_MAX, 'editorial_1200') as WorkspaceConfig['canvas']['preset'],
    backgroundColor: clampString(canvas.backgroundColor, BLUEPRINT_LIMITS.COLOR_MAX, '#FFFFFF'),
    showGrid: Boolean(canvas.showGrid),
    snapToGrid: Boolean(canvas.snapToGrid),
    gridSize: Math.max(1, Math.min(200, Math.round(Number(canvas.gridSize) || 20))),
  };
  if (typeof canvas.locked === 'boolean') {
    result.locked = canvas.locked;
  }
  return result;
}

function sanitizeBlocksForCloud(blocks: WorkspaceBlock[]): WorkspaceBlock[] {
  return blocks.slice(0, BLUEPRINT_LIMITS.BLOCKS_MAX).map((b, idx) => {
    const base = {
      id: sanitizeId(b.id, `blk-${idx + 1}`),
      x: Number(b.x) || 0,
      y: Number(b.y) || 0,
      width: Math.max(20, Number(b.width) || 200),
      height: Math.max(20, Number(b.height) || 120),
      zIndex: Math.round(Number(b.zIndex) || idx + 1),
      groupId: b.groupId ? sanitizeId(b.groupId, 'grp') : null,
    };

    if (b.kind === 'visualization') {
      return stripUndefinedDeep({
        ...base,
        kind: 'visualization' as const,
        title: clampString(b.title, BLUEPRINT_LIMITS.BLOCK_TITLE_MAX, 'Visualization'),
        config: b.config,
      });
    }

    return stripUndefinedDeep({
      ...base,
      kind: 'editorial' as const,
      variant: b.variant,
      text: clampString(b.text, BLUEPRINT_LIMITS.BLOCK_TEXT_MAX, ''),
      attachedToBlockId: b.attachedToBlockId ? sanitizeId(b.attachedToBlockId, 'blk') : null,
      style: b.style,
    });
  });
}

export async function ensureUserDocuments(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const uid = sanitizeId(user.uid);
  const displayName = clampString(user.displayName || user.email?.split('@')[0], BLUEPRINT_LIMITS.DISPLAY_NAME_MAX, 'Neecap User');
  const photoUrl = clampString(user.photoURL, BLUEPRINT_LIMITS.PHOTO_URL_MAX, '');

  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  let existingUserSnap;
  try {
    existingUserSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!existingUserSnap.exists()) {
    try {
      await setDoc(userRef, {
        uid,
        displayName,
        photoUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    const prev = existingUserSnap.data();
    if (prev.displayName !== displayName || (prev.photoUrl ?? '') !== photoUrl) {
      try {
        await updateDoc(userRef, {
          displayName,
          photoUrl,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
    }
  }

  const email = clampString(user.email, BLUEPRINT_LIMITS.EMAIL_MAX, '');
  if (email.length >= 3) {
    const privatePath = `users/${uid}/private/info`;
    const privateRef = doc(db, 'users', uid, 'private', 'info');
    let privateSnap;
    try {
      privateSnap = await getDoc(privateRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, privatePath);
    }

    if (!privateSnap.exists()) {
      try {
        await setDoc(privateRef, {
          uid,
          email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, privatePath);
      }
    } else if (privateSnap.data().email !== email) {
      try {
        await updateDoc(privateRef, {
          email,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, privatePath);
      }
    }
  }
}

export async function fetchCloudSettings(uid: string): Promise<CloudSettingsDoc | null> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/settings/preferences`;
  try {
    const snap = await getDoc(doc(db, 'users', safeUid, 'settings', 'preferences'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const theme = BLUEPRINT_LIMITS.THEME_VALUES.includes(data.theme) ? data.theme : 'system';
    return {
      theme,
      listenbrainzUsername: clampString(data.listenbrainzUsername, BLUEPRINT_LIMITS.USERNAME_MAX, ''),
      autoEnrichOnSync: Boolean(data.autoEnrichOnSync),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudSettings(
  user: User,
  next: CloudSettingsDoc
): Promise<void> {
  if (!user.emailVerified) return;
  const safeUid = sanitizeId(user.uid);
  await ensureUserDocuments(user);

  const sanitized: CloudSettingsDoc = {
    theme: BLUEPRINT_LIMITS.THEME_VALUES.includes(next.theme) ? next.theme : 'system',
    listenbrainzUsername: clampString(next.listenbrainzUsername, BLUEPRINT_LIMITS.USERNAME_MAX, ''),
    autoEnrichOnSync: Boolean(next.autoEnrichOnSync),
  };

  const path = `users/${safeUid}/settings/preferences`;
  const ref = doc(db, 'users', safeUid, 'settings', 'preferences');

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(ref, {
        ownerId: safeUid,
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    const prev = existingSnap.data();
    if (
      prev.theme === sanitized.theme &&
      prev.listenbrainzUsername === sanitized.listenbrainzUsername &&
      Boolean(prev.autoEnrichOnSync) === sanitized.autoEnrichOnSync
    ) {
      return; // Skip no-op write
    }
    try {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function listCloudWorkspaces(uid: string): Promise<WorkspaceConfig[]> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}/workspaces`;
  try {
    const q = query(
      collection(db, 'users', safeUid, 'workspaces'),
      where('ownerId', '==', safeUid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || 'Untitled Workspace'),
        version: Number(data.version || 1),
        canvas: data.canvas as WorkspaceConfig['canvas'],
        blocks: (Array.isArray(data.blocks) ? data.blocks : []) as WorkspaceBlock[],
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudWorkspace(
  user: User,
  workspace: WorkspaceConfig
): Promise<void> {
  if (!user.emailVerified) return;
  const safeUid = sanitizeId(user.uid);
  await ensureUserDocuments(user);

  const safeId = sanitizeId(workspace.id);
  const safeName = clampString(workspace.name, BLUEPRINT_LIMITS.WORKSPACE_NAME_MAX, 'Untitled Workspace') || 'Untitled Workspace';
  const safeCanvas = sanitizeCanvasForCloud(workspace.canvas);
  const safeBlocks = sanitizeBlocksForCloud(workspace.blocks);
  const safeVersion = Math.max(1, Math.min(1000000, Math.round(Number(workspace.version) || 1)));

  const path = `users/${safeUid}/workspaces/${safeId}`;
  const ref = doc(db, 'users', safeUid, 'workspaces', safeId);

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(ref, {
        id: safeId,
        ownerId: safeUid,
        name: safeName,
        version: safeVersion,
        canvas: safeCanvas,
        blocks: safeBlocks,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  } else {
    const prev = existingSnap.data();
    const nextVersion = Math.max(safeVersion, Number(prev.version || 1));
    try {
      await updateDoc(ref, {
        name: safeName,
        version: nextVersion,
        canvas: safeCanvas,
        blocks: safeBlocks,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }
}

export async function deleteCloudWorkspace(uid: string, workspaceId: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeId = sanitizeId(workspaceId);
  const path = `users/${safeUid}/workspaces/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'workspaces', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
