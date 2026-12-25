import { Navigate } from 'react-router-dom';

/** Kept as a compatibility route: "Мои паки" now lives as a tab inside /emojis. */
export default function EmojiMyPacks() {
  return <Navigate to="/emojis?tab=mine" replace />;
}
