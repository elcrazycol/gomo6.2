-- 212_messenger_members_update_policy.sql
-- Server operations like DeleteMessage→recomputeUnreadForOthers and
-- ClearHistory update chat_members rows for every member of a conversation
-- (unread_count / last_read markers). The previous policy allowed only the
-- caller's own row (or a group admin), which silently skipped the peer's row
-- under RLS. Membership of the conversation is the right scope: a member may
-- already mutate conversation state (update preview/delete messages), and the
-- handlers keep their explicit predicates.

DROP POLICY IF EXISTS members_update ON chat_members;
CREATE POLICY members_update ON chat_members FOR UPDATE
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
