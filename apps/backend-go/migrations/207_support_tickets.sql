-- 207_support_tickets.sql
--
-- Support tickets: two kinds of user -> staff conversations.
--   bug   — bug reports, handled by developer/admin.
--   admin — contact the administration/moderation, handled by moderator+
--           (moderator, curator, developer, admin).
-- A ticket is a message thread: free-form text plus attachments (JSONB array
-- of metadata pointing at objects in the private `uploads` bucket under
-- <author>/tickets/). Status is open/closed; close/reopen is role-gated in
-- the handler. Attachments are encrypted at rest and read-gated by the
-- ticket access rule.

CREATE TABLE IF NOT EXISTS support_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('bug', 'admin')),
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ,
    closed_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_author
    ON support_tickets (author_id, kind, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_kind_status
    ON support_tickets (kind, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket
    ON support_ticket_messages (ticket_id, created_at ASC);
