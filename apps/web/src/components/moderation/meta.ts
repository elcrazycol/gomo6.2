/** Shared moderation vocabulary: target/content labels and API routes. */

export const TARGET_LABELS: Record<string, string> = {
  wall_post: "Запись на стене",
  wall_comment: "Комментарий на стене",
  thread: "Запись в сабе",
  post: "Комментарий",
  user: "Пользователь",
  gomosub: "Саб",
  profile_username: "Юзернейм профиля",
  profile_avatar: "Аватар профиля",
  profile_bio: "Описание профиля",
  profile_flair: "Флейр профиля",
  tag: "Тег",
};

export const SANCTION_LABELS: Record<string, string> = {
  warn: "Предупреждение",
  mute: "Запрет писать",
  ban: "Блокировка",
};

export const STATUS_LABELS: Record<string, string> = {
  open: "Открыта",
  resolved: "Решена",
  rejected: "Отклонена",
};

/**
 * Human labels for moderation_actions.action. Both the current names
 * (resolved / rejected) and legacy names (resolve / reject) are mapped so old
 * audit rows never render as raw identifiers.
 */
export const ACTION_LABELS: Record<string, string> = {
  resolved: "Жалоба решена",
  rejected: "Жалоба отклонена",
  resolve: "Жалоба решена",
  reject: "Жалоба отклонена",
  resolve_target: "Жалобы объекта закрыты",
  delete_content: "Контент удалён",
  note: "Заметка добавлена",
  note_deleted: "Заметка удалена",
  sanction_warn: "Предупреждение",
  sanction_mute: "Запрет писать",
  sanction_ban: "Блокировка",
  unsanction: "Санкция снята",
  role_granted: "Роль выдана",
  role_revoked: "Роль снята",
  appeal_accepted: "Апелляция принята",
  appeal_rejected: "Апелляция отклонена",
  edit_username: "Изменён юзернейм",
  edit_display_name: "Изменён никнейм",
  edit_bio: "Изменено описание профиля",
  edit_flair: "Изменён флейр",
  edit_avatar: "Изменён аватар",
  tag_alias: "Тег сделан алиасом",
  tag_repoint: "Основной тег изменён",
  tag_unlink: "Алиас снят",
  tag_rename: "Тег переименован",
  tag_block: "Тег заблокирован",
  tag_unblock: "Тег разблокирован",
};

/** Canonical action values offered in the audit filter (old aliases omitted). */
export const ACTION_FILTER_VALUES = [
  "resolved",
  "rejected",
  "resolve_target",
  "delete_content",
  "note",
  "note_deleted",
  "sanction_warn",
  "sanction_mute",
  "sanction_ban",
  "unsanction",
  "role_granted",
  "role_revoked",
  "appeal_accepted",
  "appeal_rejected",
  "edit_username",
  "edit_display_name",
  "edit_bio",
  "edit_flair",
  "edit_avatar",
  "tag_alias",
  "tag_repoint",
  "tag_unlink",
  "tag_rename",
  "tag_block",
  "tag_unblock",
];

/** Moderator delete path per target type, when one exists. */
export const DELETE_ENDPOINTS: Record<
  string,
  (id: string) => { url: string; method: string }
> = {
  wall_post: (id) => ({ url: `/api/v1/moderation/posts/${id}`, method: "DELETE" }),
  thread: (id) => ({ url: `/api/v1/threads?id=eq.${encodeURIComponent(id)}`, method: "DELETE" }),
  post: (id) => ({ url: `/api/v1/posts?id=eq.${encodeURIComponent(id)}`, method: "DELETE" }),
};

export const deleteTargetRequest = (type: string, id: string) =>
  DELETE_ENDPOINTS[type]?.(id) ?? null;
