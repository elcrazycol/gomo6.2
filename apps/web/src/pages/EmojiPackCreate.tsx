import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { api } from '@/integrations/api/compat';
import { EmojiPackForm } from '@/components/emoji/EmojiPackForm';

export default function EmojiPackCreate() {
  const navigate = useNavigate();
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    api.auth.getUser().then(({ data: { user } }) => {
      if (!user) {
        navigate('/auth');
        return;
      }
      setAuthorized(true);
    });
  }, [navigate]);

  if (!authorized) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <main className="mx-auto w-full max-w-xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Назад"
          className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h1 className="text-base font-semibold tracking-tight">Новый пак</h1>
      </header>

      <section className="pt-4">
        <EmojiPackForm
          onSuccess={(packId) => {
            // Jump straight into adding emojis — the most common next step
            // after creating a pack.
            if (packId) navigate(`/emojis/edit/${packId}`);
            else navigate('/emojis/my');
          }}
          onCancel={() => navigate(-1)}
        />
      </section>
    </main>
  );
}
