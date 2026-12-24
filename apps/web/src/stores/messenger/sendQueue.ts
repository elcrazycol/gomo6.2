/**
 * One delivery at a time per chat. The composer no longer waits for a message
 * to be acknowledged (Telegram does not either), so a burst of sends would
 * otherwise reach the server out of order and land shuffled.
 */
const sendChains = new Map<string, Promise<unknown>>();

export function serializeSend<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
  const previous = sendChains.get(conversationId) ?? Promise.resolve();
  const next = previous.then(task, task);
  sendChains.set(
    conversationId,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}
