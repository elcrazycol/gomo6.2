-- 179_decouple_friendships.sql
--
-- Following and friendship are independent again.
--   * `subscriptions` is the one-directional follow graph: no approval and no
--     access to friends-only content.
--   * `friendships` holds only explicitly confirmed friends (request -> accept).
--
-- Per product decision, existing friendships (materialized from mutual follows
-- by migration 131) are reset. Subscriptions are preserved. Old friend_requests
-- rows predate the new flow and are cleared as well.

DELETE FROM friendships;
DELETE FROM friend_requests;
-- «Избранные» stories require a confirmed friendship (decision 14a): with no
-- friendships left the old close-friends selections must not linger.
DELETE FROM story_close_friends;

-- Only one pending request per unordered pair (either direction). If both
-- people want to be friends, the second request auto-accepts the first one.
DROP INDEX IF EXISTS idx_unique_pending_request;
CREATE UNIQUE INDEX idx_unique_pending_request_pair
    ON friend_requests (LEAST(sender_id, receiver_id), GREATEST(sender_id, receiver_id))
    WHERE status = 'pending';

-- Fast lookup for the rejected-request cooldown (7 days).
CREATE INDEX IF NOT EXISTS idx_friend_requests_pair_status
    ON friend_requests (sender_id, receiver_id, status, updated_at);
