-- 210_messenger_rpc_definer.sql
-- The conversation-creation RPCs insert a conversation and its members while
-- the caller's RLS context only allows rows for conversations they already
-- belong to. They must run as SECURITY DEFINER (same model as the other RPC
-- functions in 020/040), otherwise INSERT ... RETURNING id fails the SELECT
-- policy under the least-privilege gomo6_app role.
-- Bodies mirror 078 / 085; search_path is pinned per definer hardening.

CREATE OR REPLACE FUNCTION find_or_create_conversation(p_user1 UUID, p_user2 UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user1 UUID := LEAST(p_user1, p_user2);
    v_user2 UUID := GREATEST(p_user1, p_user2);
    v_conv_id UUID;
BEGIN
    SELECT id INTO v_conv_id
    FROM chat_conversations
    WHERE user1_id = v_user1 AND user2_id = v_user2
    LIMIT 1;

    IF v_conv_id IS NOT NULL THEN
        RETURN v_conv_id;
    END IF;

    INSERT INTO chat_conversations (user1_id, user2_id, encryption_key_version)
    VALUES (v_user1, v_user2, 2)
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_conv_id;

    IF v_conv_id IS NULL THEN
        SELECT id INTO v_conv_id
        FROM chat_conversations
        WHERE user1_id = v_user1 AND user2_id = v_user2
        LIMIT 1;
    END IF;

    INSERT INTO chat_members (conversation_id, user_id)
    VALUES (v_conv_id, p_user1), (v_conv_id, p_user2)
    ON CONFLICT DO NOTHING;

    RETURN v_conv_id;
END;
$$;

CREATE OR REPLACE FUNCTION find_or_create_notes_conversation(p_user UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_conv_id UUID;
BEGIN
    SELECT id INTO v_conv_id
    FROM chat_conversations
    WHERE is_notes = true AND created_by = p_user
    LIMIT 1;

    IF v_conv_id IS NOT NULL THEN
        RETURN v_conv_id;
    END IF;

    INSERT INTO chat_conversations (is_notes, created_by, encryption_key_version)
    VALUES (true, p_user, 2)
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_conv_id;

    IF v_conv_id IS NULL THEN
        SELECT id INTO v_conv_id
        FROM chat_conversations
        WHERE is_notes = true AND created_by = p_user
        LIMIT 1;
    END IF;

    INSERT INTO chat_members (conversation_id, user_id, role)
    VALUES (v_conv_id, p_user, 'admin')
    ON CONFLICT DO NOTHING;

    RETURN v_conv_id;
END;
$$;

GRANT EXECUTE ON FUNCTION find_or_create_conversation(UUID, UUID) TO PUBLIC;
GRANT EXECUTE ON FUNCTION find_or_create_notes_conversation(UUID) TO PUBLIC;
