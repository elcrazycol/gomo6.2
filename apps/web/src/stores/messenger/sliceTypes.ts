import type { StoreApi } from "zustand";
import type { MessengerStore } from "./storeTypes";

export type MessengerSet = StoreApi<MessengerStore>["setState"];
export type MessengerGet = StoreApi<MessengerStore>["getState"];
