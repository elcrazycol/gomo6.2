-- Messenger conversation lifecycle: delete chat for everyone + clear history.
--
-- The handlers remove rows through the request transaction under RLS. The
-- original schema only defined SELECT/INSERT/UPDATE policies (or narrow own-row
-- DELETE policies), so a member could not delete conversation messages or
-- cascade their satellites under a non-superuser role. These policies allow a
-- member to delete data inside a conversation they belong to; authorization
-- still comes from the explicit membership check in the Go handlers.

CREATE POLICY conv_delete ON chat_conversations
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_members cm
            WHERE cm.conversation_id = chat_conversations.id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY members_delete ON chat_members
    FOR DELETE
    USING (
        user_id = current_setting('app.current_user_id', true)::UUID
        OR EXISTS (
            SELECT 1 FROM chat_members cm
            WHERE cm.conversation_id = chat_members.conversation_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY msg_delete ON chat_messages
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_members cm
            WHERE cm.conversation_id = chat_messages.conversation_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY receipts_delete ON chat_receipts
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_messages m
            JOIN chat_members cm ON cm.conversation_id = m.conversation_id
            WHERE m.id = chat_receipts.message_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY att_delete ON message_attachments
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_messages m
            JOIN chat_members cm ON cm.conversation_id = m.conversation_id
            WHERE m.id = message_attachments.message_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY voice_listens_delete ON message_voice_listens
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_messages m
            JOIN chat_members cm ON cm.conversation_id = m.conversation_id
            WHERE m.id = message_voice_listens.message_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );

CREATE POLICY reactions_member_delete ON message_reactions
    FOR DELETE
    USING (
        EXISTS (
            SELECT 1 FROM chat_members cm
            WHERE cm.conversation_id = message_reactions.conversation_id
              AND cm.user_id = current_setting('app.current_user_id', true)::UUID
        )
    );
