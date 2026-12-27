// Typed shape of the locale resources. Every namespace is a flat map of
// string keys. Keys with plural forms carry the `_one/_few/_many/_other`
// suffixes i18next understands; they are typed as strings so the `t()` calls
// stay ergonomic.

export interface LocaleResources {
  common: Record<string, string>;
  nav: Record<string, string>;
  auth: Record<string, string>;
  settings: Record<string, string>;
  settings2: Record<string, string>;
  reactionSettings: Record<string, string>;
  reactions: Record<string, string>;
  vote: Record<string, string>;
  time: Record<string, string>;
  presence: Record<string, string>;
  notif: Record<string, string>;
  notifTypes: Record<string, string>;
  error: Record<string, string>;
  tags: Record<string, string>;
  board: Record<string, string>;
  thread: Record<string, string>;
  profile: Record<string, string>;
  actieye: Record<string, string>;
  share: Record<string, string>;
  stories: Record<string, string>;
  wrapped: Record<string, string>;
  // Achievements are a deep tree: group → level → {name, description} plus
  // category/rarity maps. i18next resolves dotted keys through nested objects.
  achievements: Record<string, unknown>;
  // Quest surface: page sections, claim buttons, chest and toast strings.
  // `daily` is one level deeper (the daily page strings), mirroring how the
  // achievements tree nests.
  quests: Record<string, string | Record<string, string>>;
  pass: Record<string, string>;
}

export type LocaleNamespace = keyof LocaleResources;
