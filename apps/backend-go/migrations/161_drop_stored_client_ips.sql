-- Privacy: stop storing client IP addresses.
--
-- Rate limiting still needs a stable per-client bucket, but it is derived as a
-- keyed HMAC of the address (internal/iphash) and kept only in Redis with the
-- limiter's TTL. The database has no use for the raw address:
--   * user_sessions.ip_address     — shown in "Devices & sessions"; the device
--                                    label, browser/OS and country are enough.
--   * user_webauthn_credentials.ip_address — passkey registration metadata.
--   * user_terms_acceptance.ip_address     — legal acceptance audit; user_id,
--                                    terms_version and created_at remain.
--   * oauth_audit_log.ip_address   — developer/OAuth audit trail; the action,
--                                    app and user remain.
--
-- Country is still derived in memory from the request IP at login
-- (geo.Lookup) and stored without the address.

ALTER TABLE user_sessions DROP COLUMN IF EXISTS ip_address;
ALTER TABLE user_webauthn_credentials DROP COLUMN IF EXISTS ip_address;
ALTER TABLE user_terms_acceptance DROP COLUMN IF EXISTS ip_address;
ALTER TABLE oauth_audit_log DROP COLUMN IF EXISTS ip_address;
