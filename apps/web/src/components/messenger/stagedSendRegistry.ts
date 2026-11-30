// ─── Staged batch registry ───────────────────────────────────────────────────
// A message whose files failed to upload keeps its local files around so the
// bubble's «Повторить» re-uploads them instead of sending an empty message.
// The registry lives outside the component tree: switching chats (or closing
// the messenger panel) must not drop a failed batch's retry.
import { releaseStaged, type StagedAttachment } from "./mediaStaging";

const batches = new Map<string, StagedAttachment[]>();

export function rememberStagedBatch(clientId: string, items: StagedAttachment[]): void {
  batches.set(clientId, items);
}

/** Returns the batch and removes it from the registry (a retry takes ownership). */
export function takeStagedBatch(clientId: string): StagedAttachment[] | null {
  const items = batches.get(clientId) ?? null;
  if (items) batches.delete(clientId);
  return items;
}

/** Forgets the batch without touching its object URLs (the files were used). */
export function forgetStagedBatch(clientId: string): void {
  batches.delete(clientId);
}

/** Forgets the batch and frees its local previews (the bubble was deleted). */
export function releaseStagedBatch(clientId: string): void {
  const items = batches.get(clientId);
  if (!items) return;
  items.forEach(releaseStaged);
  batches.delete(clientId);
}

/** Test-only reset. */
export function __resetStagedBatchesForTests(): void {
  batches.clear();
}
