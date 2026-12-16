-- 165_autoguy_system_user.sql
-- Promote the infrastructure system row (the dev-dashboard OAuth owner) into
-- the real public AutoGuy account that grants automatic profile badges. It is
-- a real users row (profile opens, avatar/fallback renders, FK-safe) but keeps
-- is_service = true so interactive login and messenger stay disabled.
UPDATE users
SET username = 'autoguy',
    display_name = 'AutoGuy',
    is_service = true,
    bio = COALESCE(NULLIF(bio, ''), 'Системный аккаунт gomo6: выдаёт профильные бейджи и награды.')
WHERE id = '00000000-0000-0000-0000-000000000000'
  AND NOT EXISTS (
    SELECT 1 FROM users WHERE username = 'autoguy' AND id <> '00000000-0000-0000-0000-000000000000'
  );
