import { Navigate } from 'react-router-dom';

export default function StickerMyPacks() {
  return <Navigate to="/stickers?tab=mine" replace />;
}
