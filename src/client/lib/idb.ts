import type { WorkspaceBlock, WorkspaceConfig } from '../../shared/types.ts';

const DB_NAME = 'neecap_music_local_v2';
const DB_VERSION = 1;

const STORES = [
  'workspace_drafts',
  'block_drafts',
  'ui_preferences',
  'local_cache',
  'recovery_state',
] as const;

export type IdbStoreName = (typeof STORES)[number];

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const storeName of STORES) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: IdbStoreName, key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet<T>(storeName: IdbStoreName, key: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Graceful no-op when browser restricts storage
  }
}

async function idbDelete(storeName: IdbStoreName, key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // No-op
  }
}

export async function saveWorkspaceDraft(workspace: WorkspaceConfig): Promise<void> {
  await idbSet('workspace_drafts', workspace.id, {
    workspace,
    draftSavedAt: new Date().toISOString(),
  });
  await idbSet('recovery_state', 'last_active_workspace', {
    workspaceId: workspace.id,
    updatedAt: new Date().toISOString(),
  });
}

export async function getWorkspaceDraft(
  workspaceId: string
): Promise<{ workspace: WorkspaceConfig; draftSavedAt: string } | null> {
  return idbGet('workspace_drafts', workspaceId);
}

export async function clearWorkspaceDraft(workspaceId: string): Promise<void> {
  await idbDelete('workspace_drafts', workspaceId);
}

export async function saveBlockDraft(block: WorkspaceBlock): Promise<void> {
  await idbSet('block_drafts', block.id, block);
}

export async function saveUiPreference<T>(key: string, value: T): Promise<void> {
  await idbSet('ui_preferences', key, value);
}

export async function getUiPreference<T>(key: string): Promise<T | null> {
  return idbGet<T>('ui_preferences', key);
}

export async function clearAllLocalCache(): Promise<void> {
  try {
    const db = await openDb();
    for (const storeName of STORES) {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  } catch {
    // Ignore
  }
}
