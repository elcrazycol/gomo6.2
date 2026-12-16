-- 166_autoguy_public_id_zero.sql
-- AutoGuy is a public system account with the reserved human number 0, so
-- every profile link points to /profile/0 instead of an ugly all-zero UUID.
UPDATE users
SET public_id = 0
WHERE id = '00000000-0000-0000-0000-000000000000'
  AND username = 'autoguy'
  AND (public_id IS NULL OR public_id = 0);
