-- 211_messenger_conv_creator_select.sql
-- CreateGroupConversation inserts a chat_conversations row with
-- RETURNING id before inserting the creator's chat_members row. PostgreSQL
-- applies the SELECT policy to RETURNING, so the creator must be able to see
-- a conversation they just created (created_by = current user) before the
-- membership row exists. Normal read paths still go through membership.

DROP POLICY IF EXISTS conv_select ON chat_conversations;
CREATE POLICY conv_select ON chat_conversations FOR SELECT
    USING (
        messenger_is_member(id, messenger_current_user_id())
        OR created_by = messenger_current_user_id()
    );
