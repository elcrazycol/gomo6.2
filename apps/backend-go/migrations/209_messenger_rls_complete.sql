-- 209_messenger_rls_complete.sql
-- Complete RLS coverage for the messenger domain so the least-privilege
-- gomo6_app role (NOSUPERUSER NOBYPASSRLS) can run every supported operation
-- without being blocked, while strangers still cannot read/write rows.
--
-- The helper functions are SECURITY DEFINER and owned by the migration runner
-- (superuser), so their lookups bypass RLS and avoid self-referential policy
-- recursion on chat_members.

CREATE OR REPLACE FUNCTION messenger_current_user_id()
RETURNS UUID
LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID
$$;

CREATE OR REPLACE FUNCTION messenger_is_member(p_conversation UUID, p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_user IS NOT NULL AND EXISTS (
        SELECT 1 FROM chat_members cm
        WHERE cm.conversation_id = p_conversation AND cm.user_id = p_user
    )
$$;

CREATE OR REPLACE FUNCTION messenger_is_group_admin(p_conversation UUID, p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_user IS NOT NULL AND EXISTS (
        SELECT 1 FROM chat_members cm
        WHERE cm.conversation_id = p_conversation AND cm.user_id = p_user AND cm.role = 'admin'
    )
$$;

CREATE OR REPLACE FUNCTION messenger_conversation_has_members(p_conversation UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (SELECT 1 FROM chat_members cm WHERE cm.conversation_id = p_conversation)
$$;

CREATE OR REPLACE FUNCTION messenger_can_access_message(p_message UUID, p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_user IS NOT NULL AND EXISTS (
        SELECT 1 FROM chat_messages m
        WHERE m.id = p_message
          AND messenger_is_member(m.conversation_id, p_user)
    )
$$;

-- True when p_user may soft-delete p_message for everyone: its author, or a
-- member of a group/service thread (the handler applies the same rule; 1:1
-- recipients may not erase the peer's message).
CREATE OR REPLACE FUNCTION messenger_can_delete_message(p_message UUID, p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p_user IS NOT NULL AND EXISTS (
        SELECT 1
        FROM chat_messages m
        JOIN chat_conversations c ON c.id = m.conversation_id
        WHERE m.id = p_message
          AND (
              m.sender_user_id = p_user
              OR (COALESCE(c.is_group, false) AND messenger_is_member(c.id, p_user))
              OR (COALESCE(c.is_service, false) AND messenger_is_member(c.id, p_user))
              OR COALESCE(c.is_notes, false) AND messenger_is_member(c.id, p_user)
          )
    )
$$;

GRANT EXECUTE ON FUNCTION messenger_current_user_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION messenger_is_member(UUID, UUID) TO PUBLIC;
GRANT EXECUTE ON FUNCTION messenger_is_group_admin(UUID, UUID) TO PUBLIC;
GRANT EXECUTE ON FUNCTION messenger_conversation_has_members(UUID) TO PUBLIC;
GRANT EXECUTE ON FUNCTION messenger_can_access_message(UUID, UUID) TO PUBLIC;
GRANT EXECUTE ON FUNCTION messenger_can_delete_message(UUID, UUID) TO PUBLIC;

-- Enable + FORCE RLS everywhere and replace the historical policies with one
-- coherent set. FORCE makes table owners subject to policies too; only
-- superusers/BYPASSRLS are exempt (the reason gomo6_app exists).
DO $$
DECLARE
    t TEXT;
    pol RECORD;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'chat_conversations', 'chat_members', 'chat_messages', 'chat_receipts',
        'message_attachments', 'message_reactions', 'message_voice_listens',
        'chat_pinned_messages', 'messenger_device_keys', 'messenger_notes_keys'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
            EXECUTE format('DROP POLICY %I ON %I', pol.policyname, t);
        END LOOP;
    END LOOP;
END $$;

-- chat_conversations
CREATE POLICY conv_select ON chat_conversations FOR SELECT
    USING (messenger_is_member(id, messenger_current_user_id()));
CREATE POLICY conv_insert ON chat_conversations FOR INSERT
    WITH CHECK (messenger_current_user_id() IS NOT NULL);
CREATE POLICY conv_update ON chat_conversations FOR UPDATE
    USING (messenger_is_member(id, messenger_current_user_id()));
CREATE POLICY conv_delete ON chat_conversations FOR DELETE
    USING (messenger_is_member(id, messenger_current_user_id()));

-- chat_members
CREATE POLICY members_select ON chat_members FOR SELECT
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY members_insert ON chat_members FOR INSERT
    WITH CHECK (
        messenger_current_user_id() IS NOT NULL AND (
            messenger_is_group_admin(conversation_id, messenger_current_user_id())
            OR (
                user_id = messenger_current_user_id()
                AND (
                    NOT messenger_conversation_has_members(conversation_id)
                    OR messenger_is_member(conversation_id, messenger_current_user_id())
                )
            )
        )
    );
CREATE POLICY members_update ON chat_members FOR UPDATE
    USING (
        user_id = messenger_current_user_id()
        OR messenger_is_group_admin(conversation_id, messenger_current_user_id())
    );
CREATE POLICY members_delete ON chat_members FOR DELETE
    USING (
        user_id = messenger_current_user_id()
        OR messenger_is_group_admin(conversation_id, messenger_current_user_id())
    );

-- chat_messages
CREATE POLICY msg_select ON chat_messages FOR SELECT
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY msg_insert ON chat_messages FOR INSERT
    WITH CHECK (
        sender_user_id = messenger_current_user_id()
        AND messenger_is_member(conversation_id, messenger_current_user_id())
    );
CREATE POLICY msg_update ON chat_messages FOR UPDATE
    USING (messenger_can_delete_message(id, messenger_current_user_id()))
    WITH CHECK (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY msg_delete ON chat_messages FOR DELETE
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));

-- chat_receipts
CREATE POLICY receipts_select ON chat_receipts FOR SELECT
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));
CREATE POLICY receipts_insert ON chat_receipts FOR INSERT
    WITH CHECK (
        user_id = messenger_current_user_id()
        AND messenger_can_access_message(message_id, messenger_current_user_id())
    );
CREATE POLICY receipts_update ON chat_receipts FOR UPDATE
    USING (
        user_id = messenger_current_user_id()
        AND messenger_can_access_message(message_id, messenger_current_user_id())
    );
CREATE POLICY receipts_delete ON chat_receipts FOR DELETE
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));

-- message_attachments
CREATE POLICY att_select ON message_attachments FOR SELECT
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));
CREATE POLICY att_insert ON message_attachments FOR INSERT
    WITH CHECK (messenger_can_access_message(message_id, messenger_current_user_id()));
CREATE POLICY att_update ON message_attachments FOR UPDATE
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));
CREATE POLICY att_delete ON message_attachments FOR DELETE
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));

-- message_reactions
CREATE POLICY reactions_select ON message_reactions FOR SELECT
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY reactions_insert ON message_reactions FOR INSERT
    WITH CHECK (
        user_id = messenger_current_user_id()
        AND messenger_is_member(conversation_id, messenger_current_user_id())
    );
CREATE POLICY reactions_update ON message_reactions FOR UPDATE
    USING (user_id = messenger_current_user_id());
CREATE POLICY reactions_delete ON message_reactions FOR DELETE
    USING (
        user_id = messenger_current_user_id()
        OR messenger_is_member(conversation_id, messenger_current_user_id())
    );

-- message_voice_listens
CREATE POLICY voice_listens_select ON message_voice_listens FOR SELECT
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));
CREATE POLICY voice_listens_insert ON message_voice_listens FOR INSERT
    WITH CHECK (
        user_id = messenger_current_user_id()
        AND messenger_can_access_message(message_id, messenger_current_user_id())
    );
CREATE POLICY voice_listens_update ON message_voice_listens FOR UPDATE
    USING (user_id = messenger_current_user_id());
CREATE POLICY voice_listens_delete ON message_voice_listens FOR DELETE
    USING (messenger_can_access_message(message_id, messenger_current_user_id()));

-- chat_pinned_messages
CREATE POLICY pins_select ON chat_pinned_messages FOR SELECT
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY pins_insert ON chat_pinned_messages FOR INSERT
    WITH CHECK (
        pinned_by = messenger_current_user_id()
        AND messenger_is_member(conversation_id, messenger_current_user_id())
    );
CREATE POLICY pins_update ON chat_pinned_messages FOR UPDATE
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));
CREATE POLICY pins_delete ON chat_pinned_messages FOR DELETE
    USING (messenger_is_member(conversation_id, messenger_current_user_id()));

-- messenger_device_keys (public keys readable by authenticated users; writes owner-only)
CREATE POLICY device_keys_select ON messenger_device_keys FOR SELECT
    USING (messenger_current_user_id() IS NOT NULL OR user_id = messenger_current_user_id());
CREATE POLICY device_keys_insert ON messenger_device_keys FOR INSERT
    WITH CHECK (user_id = messenger_current_user_id());
CREATE POLICY device_keys_update ON messenger_device_keys FOR UPDATE
    USING (user_id = messenger_current_user_id());
CREATE POLICY device_keys_delete ON messenger_device_keys FOR DELETE
    USING (user_id = messenger_current_user_id());

-- messenger_notes_keys (owner-only, wrapped client key)
CREATE POLICY notes_keys_select ON messenger_notes_keys FOR SELECT
    USING (user_id = messenger_current_user_id());
CREATE POLICY notes_keys_insert ON messenger_notes_keys FOR INSERT
    WITH CHECK (user_id = messenger_current_user_id());
CREATE POLICY notes_keys_update ON messenger_notes_keys FOR UPDATE
    USING (user_id = messenger_current_user_id());
CREATE POLICY notes_keys_delete ON messenger_notes_keys FOR DELETE
    USING (user_id = messenger_current_user_id());
