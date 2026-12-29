import type { StoreApi } from "zustand";
import type { MessengerStore } from "./storeTypes";

type MessengerStoreApi = Pick<StoreApi<MessengerStore>, "getState" | "setState">;
type MessengerSetStateArg =
  | MessengerStore
  | Partial<MessengerStore>
  | ((state: MessengerStore) => MessengerStore | Partial<MessengerStore>);

let boundApi: MessengerStoreApi | null = null;

/** Binds the live Zustand store so extracted helpers can read/write it without
 *  importing the store module (which would create an ESM import cycle). */
export function bindMessengerStore(api: MessengerStoreApi): void {
  boundApi = api;
}

export function getMessengerState(): MessengerStore {
  if (!boundApi) throw new Error("messenger store is not bound yet");
  return boundApi.getState();
}

export function setMessengerState(next: MessengerSetStateArg): void {
  if (!boundApi) throw new Error("messenger store is not bound yet");
  boundApi.setState(next as never);
}
