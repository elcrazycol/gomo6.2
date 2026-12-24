import type { MessageView } from "@/components/messenger/types";

const latestEventIds = new Map<string, string>();

function maxEventId(a: string, b: string): string {
  const left = a.replace(/^0+(?=\d)/, "");
  const right = b.replace(/^0+(?=\d)/, "");
  if (left.length !== right.length) return left.length > right.length ? left : right;
  return left >= right ? left : right;
}

export function rememberLatestEventId(conversationId: string, messages: MessageView[]): void {
  const eventIds = messages
    .map((message) => message.event_id)
    .filter((id): id is string => typeof id === "string" && /^\d+$/.test(id));
  if (eventIds.length > 0) {
    latestEventIds.set(conversationId, eventIds.reduce(maxEventId));
  }
}

export function getLatestEventId(conversationId: string): string | undefined {
  return latestEventIds.get(conversationId);
}

export function clearEventCursors(): void {
  latestEventIds.clear();
}
