import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, Lock, RotateCcw, ShieldCheck } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { messengerApi } from "@/services/messengerApi";
import { useMessengerStore } from "@/stores/messengerStore";
import {
  clearNotesKey,
  createNotesKeyBackup,
  decryptNoteWithRawKey,
  exportNotesKey,
  hasNotesKey,
  importNotesKey,
  isValidRecoveryCode,
  NOTES_LOCKED,
  NOTES_MARKER_PREFIX,
  notesKeyBackupFingerprint,
  notesKeyFingerprint,
  rewrapNotesKeyPassphrase,
  rewrapNotesRecovery,
  unwrapNotesKeyBackup,
} from "@/utils/notesCrypto";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Active notes conversation id — messages are reloaded/re-encrypted on key change. */
  conversationId?: string;
  /** How many loaded notes currently fail to decrypt with this device's key. */
  lockedCount?: number;
  /** Whether the notes chat has any encrypted content (shows restore instead of fresh setup). */
  hasEncryptedNotes?: boolean;
  /** Called after the key/backup changed so the chat can refresh its banner state. */
  onKeyChanged?: () => void;
}

type Panel =
  | "main"
  | "setup"
  | "unlock"
  | "recovery"
  | "legacy"
  | "restore"
  | "change-pass"
  | "other"
  | "verify"
  | "show-recovery";

type SensitiveAction = "change-pass" | "rotate-recovery" | "copy-key" | "forget";

const MIN_PASSPHRASE = 8;

/**
 * Notes encryption panel.
 *
 * Cross-device convenience: the random notes key is wrapped with a key derived
 * from the user's passphrase (plus a separate recovery code) and that opaque
 * backup is stored on the server. On another device the user enters only the
 * passphrase (or recovery code); the key is unwrapped locally. If the device
 * already had a different key, its readable notes are re-encrypted under the
 * restored key. The server never sees the passphrase, code or data key.
 */
export function NotesSettingsDialog({
  open,
  onOpenChange,
  conversationId,
  lockedCount = 0,
  hasEncryptedNotes = false,
  onKeyChanged,
}: Props) {
  const [hasKey, setHasKey] = useState(false);
  const [backup, setBackup] = useState<string | null | undefined>(undefined);
  const [panel, setPanel] = useState<Panel>("main");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState<"code" | "key" | null>(null);
  const [keyMismatch, setKeyMismatch] = useState(false);
  const [verifyAction, setVerifyAction] = useState<SensitiveAction | null>(null);
  const [verifyMode, setVerifyMode] = useState<"passphrase" | "recovery">("passphrase");
  const [verifyInput, setVerifyInput] = useState("");

  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [legacyKey, setLegacyKey] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  const hasEncryptedRef = useRef(hasEncryptedNotes);
  hasEncryptedRef.current = hasEncryptedNotes;

  const resetForm = useCallback(() => {
    setError(null);
    setStatus(null);
    setCopied(null);
    setVerifyAction(null);
    setVerifyMode("passphrase");
    setVerifyInput("");
    setPassphrase("");
    setConfirmPassphrase("");
    setRecoveryInput("");
    setLegacyKey("");
    setRecoveryCode(null);
    setKeyMismatch(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    resetForm();
    const local = hasNotesKey();
    setHasKey(local);
    setBackup(undefined);
    setPanel(local ? "main" : hasEncryptedRef.current ? "restore" : "setup");

    void (async () => {
      try {
        if (typeof messengerApi.getNotesKey !== "function") {
          if (!cancelled) setBackup(null);
          return;
        }
        const resp = await messengerApi.getNotesKey();
        if (cancelled) return;
        const payload = resp?.payload ?? null;
        setBackup(payload);
        if (!local) setPanel(payload ? "unlock" : hasEncryptedRef.current ? "restore" : "setup");
        else setPanel(payload ? "main" : "setup");
      } catch {
        if (cancelled) return;
        setBackup(null);
        setPanel(local ? "main" : hasEncryptedRef.current ? "restore" : "setup");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, conversationId, resetForm]);

  useEffect(() => {
    if (!open || !backup || !hasKey) {
      setKeyMismatch(false);
      return;
    }
    let cancelled = false;
    const backupFp = notesKeyBackupFingerprint(backup);
    if (!backupFp) return;
    void notesKeyFingerprint().then((localFp) => {
      if (cancelled) return;
      setKeyMismatch(Boolean(localFp && localFp !== backupFp));
    }).catch(() => {
      // Fingerprint is diagnostic only.
    });
    return () => {
      cancelled = true;
    };
  }, [open, backup, hasKey]);

  const applyKeyChange = useCallback(async (
    previousRawKey: string | null,
    nextRawKey: string,
  ): Promise<string> => {
    const store = useMessengerStore.getState();
    if (previousRawKey && previousRawKey !== nextRawKey && conversationId) {
      const result = await store.reencryptNotesWithActiveKey(conversationId, previousRawKey);
      const finalLocked = useMessengerStore.getState().messages
        .filter((message) => !message.is_deleted && message.content === NOTES_LOCKED).length;
      if (result.migrated > 0) {
        return finalLocked > 0
          ? `Перенесено заметок: ${result.migrated}; ещё ${finalLocked} не открылись`
          : `Перенесено заметок: ${result.migrated}`;
      }
      return finalLocked > 0 ? `Ключ применён, но ${finalLocked} заметок не открылись` : "Ключ применён";
    }
    if (conversationId) {
      try {
        await store.loadMessages(conversationId);
      } catch {
        // The chat's own error banner covers a load failure.
      }
    }
    try {
      await store.loadConversations({ force: true });
    } catch {
      // Previews refresh on the next open; the key itself is already active.
    }
    const finalLocked = useMessengerStore.getState().messages
      .filter((message) => !message.is_deleted && message.content === NOTES_LOCKED).length;
    return finalLocked > 0
      ? `Ключ применён, но ${finalLocked} заметок не открылись`
      : "Заметки открыты";
  }, [conversationId]);

  const saveBackup = useCallback(async (payload: string) => {
    await messengerApi.putNotesKey(payload);
    setBackup(payload);
    onKeyChanged?.();
  }, [onKeyChanged]);

  const handleSetup = useCallback(async () => {
    if (busy) return;
    if (passphrase.trim().length < MIN_PASSPHRASE) {
      setError(`Парольная фраза должна быть не короче ${MIN_PASSPHRASE} символов`);
      return;
    }
    if (passphrase.trim() !== confirmPassphrase.trim()) {
      setError("Парольные фразы не совпадают");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const created = await createNotesKeyBackup(passphrase);
      if (!created) {
        setError("Не удалось создать ключ");
        return;
      }
      await saveBackup(created.payload);
      setHasKey(true);
      setKeyMismatch(false);
      setPassphrase("");
      setConfirmPassphrase("");
      setRecoveryCode(created.recoveryCode);
      setPanel("show-recovery");
    } catch {
      setError("Не удалось сохранить ключ на сервере");
    } finally {
      setBusy(false);
    }
  }, [busy, confirmPassphrase, passphrase, saveBackup]);

  const handleChangePassphrase = useCallback(async () => {
    if (busy || !backup) return;
    if (passphrase.trim().length < MIN_PASSPHRASE) {
      setError(`Парольная фраза должна быть не короче ${MIN_PASSPHRASE} символов`);
      return;
    }
    if (passphrase.trim() !== confirmPassphrase.trim()) {
      setError("Парольные фразы не совпадают");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await rewrapNotesKeyPassphrase(backup, passphrase);
      if (!next) {
        setError("Не удалось изменить парольную фразу");
        return;
      }
      await saveBackup(next.payload);
      setPassphrase("");
      setConfirmPassphrase("");
      if (next.recoveryCode) {
        setRecoveryCode(next.recoveryCode);
        setPanel("show-recovery");
      } else {
        setStatus("Парольная фраза изменена");
        setPanel("main");
      }
    } catch {
      setError("Не удалось сохранить ключ на сервере");
    } finally {
      setBusy(false);
    }
  }, [backup, busy, confirmPassphrase, passphrase, saveBackup]);

  const finishUnlock = useCallback(async (
    previousRawKey: string | null,
    nextRawKey: string,
    successPrefix: string,
  ) => {
    const ok = await importNotesKey(nextRawKey);
    if (!ok) {
      setError("Не удалось применить ключ");
      return;
    }
    setHasKey(true);
    const result = await applyKeyChange(previousRawKey, nextRawKey);
    setStatus(result || successPrefix);
    // The key just changed while `hasKey`/`backup` state may stay the same, so
    // recompute the mismatch flag explicitly instead of waiting for the effect.
    try {
      const [localFp, backupFp] = await Promise.all([
        notesKeyFingerprint(),
        Promise.resolve(notesKeyBackupFingerprint(backup)),
      ]);
      setKeyMismatch(Boolean(localFp && backupFp && localFp !== backupFp));
    } catch {
      setKeyMismatch(false);
    }
    setPassphrase("");
    setConfirmPassphrase("");
    setRecoveryInput("");
    setLegacyKey("");
    setPanel("main");
    onKeyChanged?.();
  }, [applyKeyChange, backup, onKeyChanged]);

  const handleUnlock = useCallback(async (kind: "passphrase" | "recovery") => {
    if (busy || !backup) return;
    const secret = kind === "passphrase" ? passphrase : recoveryInput;
    if (kind === "recovery" && !isValidRecoveryCode(secret)) {
      setError("Неверный код восстановления");
      return;
    }
    if (!secret.trim()) {
      setError(kind === "passphrase" ? "Введи парольную фразу" : "Введи код восстановления");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const nextRaw = await unwrapNotesKeyBackup(backup, secret, kind);
      if (!nextRaw) {
        setError(kind === "passphrase" ? "Неверная парольная фраза" : "Неверный код восстановления");
        return;
      }
      const previousRaw = await exportNotesKey();
      await finishUnlock(previousRaw, nextRaw, "Ключ восстановлен");
    } catch {
      setError("Не удалось открыть заметки");
    } finally {
      setBusy(false);
    }
  }, [backup, busy, finishUnlock, passphrase, recoveryInput]);

  const handleRestoreLegacy = useCallback(async () => {
    if (busy) return;
    const hex = legacyKey.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      setError("Старый ключ должен состоять из 64 hex-символов");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      if (conversationId && hasEncryptedRef.current) {
        // Verify that the pasted key actually opens at least one note before
        // replacing the active key (prevents a typo locking every note).
        try {
          const page = await messengerApi.getMessages(conversationId);
          let hadCiphertext = false;
          let decryptsAny = false;
          for (const message of page) {
            if (message.is_deleted || !message.content?.startsWith(NOTES_MARKER_PREFIX)) continue;
            hadCiphertext = true;
            const plain = await decryptNoteWithRawKey(message.content, conversationId, hex);
            if (plain !== null) {
              decryptsAny = true;
              break;
            }
          }
          if (hadCiphertext && !decryptsAny) {
            setError("Этот ключ не подходит к заметкам");
            return;
          }
        } catch {
          // If the verification request fails, let the import itself decide.
        }
      }
      const previousRaw = await exportNotesKey();
      await finishUnlock(previousRaw, hex.toLowerCase(), "Ключ применён");
    } catch {
      setError("Не удалось применить ключ");
    } finally {
      setBusy(false);
    }
  }, [busy, conversationId, finishUnlock, legacyKey]);

  const handleCopyRecovery = useCallback(async () => {
    if (!recoveryCode) return;
    try {
      await navigator.clipboard.writeText(recoveryCode);
      setCopied("code");
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      // Clipboard unavailable — the code stays visible to copy by hand.
    }
  }, [recoveryCode]);

  const startVerify = useCallback((action: SensitiveAction) => {
    setError(null);
    setStatus(null);
    setVerifyAction(action);
    setVerifyMode("passphrase");
    setVerifyInput("");
    setPanel("verify");
  }, []);

  const handleVerify = useCallback(async () => {
    if (busy || !backup || !verifyAction) return;
    const secret = verifyInput;
    if (!secret.trim()) {
      setError(verifyMode === "passphrase" ? "Введи текущую парольную фразу" : "Введи код восстановления");
      return;
    }
    if (verifyMode === "recovery" && !isValidRecoveryCode(secret)) {
      setError("Неверный код восстановления");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const expectedRaw = await unwrapNotesKeyBackup(backup, secret, verifyMode);
      const activeRaw = await exportNotesKey();
      if (!expectedRaw || !activeRaw || expectedRaw !== activeRaw) {
        setError(verifyMode === "passphrase"
          ? "Неверная текущая парольная фраза"
          : "Неверный код восстановления");
        return;
      }
      const action = verifyAction;
      setVerifyInput("");
      if (action === "change-pass") {
        setPassphrase("");
        setConfirmPassphrase("");
        setPanel("change-pass");
        return;
      }
      if (action === "rotate-recovery") {
        const next = await rewrapNotesRecovery(backup);
        if (!next) {
          setError("Не удалось создать код восстановления");
          return;
        }
        await saveBackup(next.payload);
        setRecoveryCode(next.recoveryCode);
        setPanel("show-recovery");
        return;
      }
      if (action === "copy-key") {
        try {
          await navigator.clipboard.writeText(activeRaw);
          setCopied("key");
          window.setTimeout(() => setCopied(null), 2000);
          setStatus("Резервный ключ скопирован в буфер обмена");
          setPanel("main");
        } catch {
          setError("Не удалось скопировать ключ");
        }
        return;
      }
      if (action === "forget") {
        clearNotesKey();
        setHasKey(false);
        onKeyChanged?.();
        const store = useMessengerStore.getState();
        if (conversationId) {
          try {
            await store.loadMessages(conversationId);
          } catch {
            // Chat banner covers it.
          }
        }
        try {
          await store.loadConversations({ force: true });
        } catch {
          // Best-effort preview refresh.
        }
        setStatus("Ключ удалён с этого устройства");
        setPanel(backup ? "unlock" : hasEncryptedRef.current ? "restore" : "setup");
      }
    } catch {
      setError("Не удалось проверить данные");
    } finally {
      setBusy(false);
    }
  }, [backup, busy, conversationId, onKeyChanged, saveBackup, verifyAction, verifyInput, verifyMode]);

  const openRecoveryPanel = useCallback(() => {
    setError(null);
    setStatus(null);
    setRecoveryInput("");
    setPanel("recovery");
  }, []);
  const openLegacyPanel = useCallback(() => {
    setError(null);
    setStatus(null);
    setLegacyKey("");
    setPanel("legacy");
  }, []);
  const openOtherPanel = useCallback(() => {
    setError(null);
    setStatus(null);
    setPassphrase("");
    setRecoveryInput("");
    setLegacyKey("");
    setPanel("other");
  }, []);
  const goBack = useCallback(() => {
    setError(null);
    setStatus(null);
    setVerifyAction(null);
    setVerifyInput("");
    setVerifyMode("passphrase");
    setPassphrase("");
    setConfirmPassphrase("");
    setRecoveryInput("");
    setLegacyKey("");
    if (!hasKey) {
      setPanel(backup ? "unlock" : hasEncryptedRef.current ? "restore" : "setup");
    } else if (!backup) {
      setPanel("setup");
    } else {
      setPanel("main");
    }
  }, [backup, hasKey]);

  const errorBox = error && <div className="notes-key-error" role="alert">{error}</div>;
  const statusBox = status && <div className="notes-key-status" role="status">{status}</div>;

  const passphraseFields = (
    <>
      <input
        type="password"
        className="notes-key-input"
        value={passphrase}
        onChange={(event) => setPassphrase(event.target.value)}
        placeholder="Парольная фраза"
        aria-label="Парольная фраза"
        autoComplete="new-password"
        spellCheck={false}
        disabled={busy}
      />
      <input
        type="password"
        className="notes-key-input"
        value={confirmPassphrase}
        onChange={(event) => setConfirmPassphrase(event.target.value)}
        placeholder="Повтори парольную фразу"
        aria-label="Повтори парольную фразу"
        autoComplete="new-password"
        spellCheck={false}
        disabled={busy}
      />
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="notes-settings-dialog notes-key-dialog max-w-sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="notes-key-title">
            <span className="notes-key-title-icon"><Lock size={15} /></span>
            Заметки
          </DialogTitle>
        </DialogHeader>

        <div className="notes-settings-body notes-key-body">
          {panel === "show-recovery" && recoveryCode && (
            <>
              <p className="notes-settings-text">
                Сохрани код восстановления. Он показывается один раз и позволит открыть заметки,
                если забыть парольную фразу. Никому его не передавай.
              </p>
              <div className="notes-key-code" aria-label="Код восстановления">{recoveryCode}</div>
              <button type="button" className="notes-key-secondary" onClick={handleCopyRecovery}>
                {copied === "code" ? <Check size={14} /> : <Copy size={14} />}
                {copied === "code" ? "Скопировано" : "Скопировать код"}
              </button>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-primary" onClick={() => setPanel("main")}>
                  Готово
                </button>
              </div>
            </>
          )}

          {panel === "main" && backup && hasKey && (
            <>
              <div className="notes-key-state">
                <ShieldCheck size={18} />
                <div>
                  <strong>Защищено парольной фразой</strong>
                  <span>Ключ зашифрован и сохранён на сервере в зашифрованном виде.</span>
                </div>
              </div>
              {statusBox}
              {(lockedCount > 0 || keyMismatch) && (
                <div className="notes-key-conflict">
                  <div className="notes-key-conflict-title">
                    <KeyRound size={14} />
                    {lockedCount > 0
                      ? `${lockedCount} заметок зашифрованы другим ключом`
                      : "Ключ на этом устройстве отличается от сохранённого"}
                  </div>
                  <p>Восстанови ключ с другого устройства — заметки перешифруются под один ключ.</p>
                  <button type="button" className="notes-key-primary" onClick={openOtherPanel}>
                    Восстановить и перешифровать
                  </button>
                </div>
              )}
              {errorBox}
              <p className="notes-key-hint">
                Смена фразы, новый код восстановления, копирование и удаление ключа требуют
                подтверждения текущей парольной фразой или кодом восстановления.
              </p>
              <div className="notes-key-actions">
                {!keyMismatch && (
                  <>
                    <button
                      type="button"
                      className="notes-key-action"
                      onClick={() => startVerify("change-pass")}
                      disabled={busy}
                    >
                      Сменить парольную фразу
                    </button>
                    <button
                      type="button"
                      className="notes-key-action"
                      onClick={() => startVerify("rotate-recovery")}
                      disabled={busy}
                    >
                      <RotateCcw size={14} /> Новый код восстановления
                    </button>
                  </>
                )}
                {lockedCount === 0 && !keyMismatch && (
                  <button type="button" className="notes-key-action" onClick={openOtherPanel} disabled={busy}>
                    Восстановить ключ с другого устройства
                  </button>
                )}
                <button
                  type="button"
                  className="notes-key-link"
                  onClick={() => startVerify("copy-key")}
                  disabled={busy}
                >
                  {copied === "key" ? "Резервный ключ скопирован" : "Скопировать резервный ключ (64 символа)"}
                </button>
              </div>
              <div className="notes-key-danger-zone">
                <button
                  type="button"
                  className="notes-key-link notes-key-forget"
                  onClick={() => startVerify("forget")}
                  disabled={busy}
                >
                  Забыть ключ на этом устройстве
                </button>
              </div>
            </>
          )}

          {panel === "setup" && (
            <>
              <p className="notes-settings-text">
                {hasKey
                  ? "Задай парольную фразу — ключ зашифруется ею и сохранится на сервере. На другом устройстве введи ту же фразу, чтобы открыть заметки."
                  : "Задай парольную фразу, чтобы заметки открывались на всех устройствах. Текст заметок остаётся зашифрованным на устройстве."}
              </p>
              {errorBox}
              <div className="notes-key-fields">
                {passphraseFields}
                <p className="notes-key-hint">Минимум {MIN_PASSPHRASE} символов. Забытую фразу можно заменить кодом восстановления.</p>
              </div>
              <div className="notes-key-footer">
                {hasKey && backup === null && (
                  <button
                    type="button"
                    className="notes-key-link"
                    onClick={() => setPanel("legacy")}
                    disabled={busy}
                  >
                    Ввести старый ключ
                  </button>
                )}
                {!hasKey && hasEncryptedRef.current && (
                  <button
                    type="button"
                    className="notes-key-link"
                    onClick={goBack}
                    disabled={busy}
                  >
                    У меня есть старый ключ
                  </button>
                )}
                <button
                  type="button"
                  className="notes-key-primary"
                  onClick={() => void handleSetup()}
                  disabled={busy}
                >
                  {busy ? "Сохраняем…" : "Защитить парольной фразой"}
                </button>
              </div>
            </>
          )}

          {panel === "unlock" && backup && (
            <>
              <p className="notes-settings-text">
                Заметки зашифрованы на устройстве. Введи парольную фразу, чтобы открыть их здесь.
              </p>
              {statusBox}
              {errorBox}
              <div className="notes-key-fields">
                <input
                  type="password"
                  className="notes-key-input"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                  placeholder="Парольная фраза"
                  aria-label="Парольная фраза"
                  autoComplete="current-password"
                  spellCheck={false}
                  disabled={busy}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void handleUnlock("passphrase");
                  }}
                />
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-primary" onClick={() => void handleUnlock("passphrase")} disabled={busy}>
                  {busy ? "Открываем…" : "Открыть"}
                </button>
              </div>
              <div className="notes-key-alt-actions">
                <button type="button" className="notes-key-link" onClick={openRecoveryPanel} disabled={busy}>
                  Забыл(а) фразу — ввести код восстановления
                </button>
                <button type="button" className="notes-key-link" onClick={openLegacyPanel} disabled={busy}>
                  Ввести старый ключ
                </button>
              </div>
            </>
          )}

          {panel === "recovery" && backup && (
            <>
              <p className="notes-settings-text">
                Вставь код восстановления из 40 hex-символов, который ты сохранил(а) при настройке.
              </p>
              {errorBox}
              <div className="notes-key-fields">
                <input
                  type="text"
                  className="notes-key-input notes-key-mono"
                  value={recoveryInput}
                  onChange={(event) => setRecoveryInput(event.target.value)}
                  placeholder="xxxx-xxxx-xxxx-…"
                  aria-label="Код восстановления"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void handleUnlock("recovery");
                  }}
                />
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-link" onClick={goBack} disabled={busy}>Назад</button>
                <button type="button" className="notes-key-primary" onClick={() => void handleUnlock("recovery")} disabled={busy}>
                  {busy ? "Открываем…" : "Открыть"}
                </button>
              </div>
            </>
          )}

          {panel === "legacy" && (
            <>
              <p className="notes-settings-text">
                Вставь старый 64-символьный ключ шифрования заметок.
                {hasKey ? " Заметки, которые открываются здесь, будут перешифрованы под него." : ""}
              </p>
              {errorBox}
              <div className="notes-key-fields">
                <input
                  type="text"
                  className="notes-key-input notes-key-mono"
                  value={legacyKey}
                  onChange={(event) => setLegacyKey(event.target.value)}
                  placeholder="64 hex-символа"
                  aria-label="Старый ключ шифрования заметок"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-link" onClick={goBack} disabled={busy}>Назад</button>
                <button type="button" className="notes-key-primary" onClick={() => void handleRestoreLegacy()} disabled={busy}>
                  {busy ? "Открываем…" : "Применить ключ"}
                </button>
              </div>
            </>
          )}

          {panel === "restore" && !hasKey && (
            <>
              <p className="notes-settings-text">
                На этом устройстве нет ключа, а заметки уже зашифрованы. Вставь старый 64-символьный
                ключ, чтобы их прочитать.
              </p>
              {errorBox}
              <div className="notes-key-fields">
                <input
                  type="text"
                  className="notes-key-input notes-key-mono"
                  value={legacyKey}
                  onChange={(event) => setLegacyKey(event.target.value)}
                  placeholder="64 hex-символа"
                  aria-label="Старый ключ шифрования заметок"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-link" onClick={() => setPanel("setup")} disabled={busy}>
                  Создать новый ключ
                </button>
                <button type="button" className="notes-key-primary" onClick={() => void handleRestoreLegacy()} disabled={busy}>
                  {busy ? "Открываем…" : "Открыть заметки"}
                </button>
              </div>
              {backup === null && (
                <p className="notes-key-hint">
                  Если ключа нет и парольная фраза не была настроена, восстановить старые заметки
                  невозможно — можно создать новый ключ для новых записей.
                </p>
              )}
            </>
          )}

          {panel === "verify" && backup && hasKey && verifyAction && (
            <>
              <p className="notes-settings-text">
                {verifyAction === "change-pass"
                  ? "Смена парольной фразы"
                  : verifyAction === "rotate-recovery"
                    ? "Новый код восстановления"
                    : verifyAction === "copy-key"
                      ? "Копирование резервного ключа"
                      : "Удаление ключа с устройства"}
                {" — "}подтверди {verifyMode === "passphrase" ? "текущую парольную фразу" : "текущий код восстановления"}.
              </p>
              {errorBox}
              <div className="notes-key-fields">
                <input
                  type={verifyMode === "passphrase" ? "password" : "text"}
                  className={`notes-key-input${verifyMode === "recovery" ? " notes-key-mono" : ""}`}
                  value={verifyInput}
                  onChange={(event) => setVerifyInput(event.target.value)}
                  placeholder={verifyMode === "passphrase" ? "Текущая парольная фраза" : "Текущий код восстановления"}
                  aria-label={verifyMode === "passphrase" ? "Текущая парольная фраза" : "Текущий код восстановления"}
                  autoComplete="current-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void handleVerify();
                  }}
                />
              </div>
              <div className="notes-key-footer">
                <button
                  type="button"
                  className="notes-key-link"
                  onClick={() => {
                    setError(null);
                    setVerifyMode(verifyMode === "passphrase" ? "recovery" : "passphrase");
                    setVerifyInput("");
                  }}
                  disabled={busy}
                >
                  {verifyMode === "passphrase" ? "Подтвердить кодом восстановления" : "Подтвердить парольной фразой"}
                </button>
                <button type="button" className="notes-key-link" onClick={goBack} disabled={busy}>Отмена</button>
                <button type="button" className="notes-key-primary" onClick={() => void handleVerify()} disabled={busy}>
                  {busy ? "Проверяем…" : "Подтвердить"}
                </button>
              </div>
            </>
          )}

          {panel === "change-pass" && backup && (
            <>
              <p className="notes-settings-text">
                Новая парольная фраза заменит старую. Заметки перешифровывать не нужно.
              </p>
              {errorBox}
              <div className="notes-key-fields">
                {passphraseFields}
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-link" onClick={goBack} disabled={busy}>Отмена</button>
                <button type="button" className="notes-key-primary" onClick={() => void handleChangePassphrase()} disabled={busy}>
                  {busy ? "Сохраняем…" : "Сохранить"}
                </button>
              </div>
            </>
          )}

          {panel === "other" && hasKey && (
            <>
              <p className="notes-settings-text">
                Введи парольную фразу или код восстановления с другого устройства. Заметки,
                которые открываются здесь, будут перешифрованы под выбранный ключ.
              </p>
              {statusBox}
              {errorBox}
              {backup && (
                <div className="notes-key-fields">
                  <input
                    type="password"
                    className="notes-key-input"
                    value={passphrase}
                    onChange={(event) => setPassphrase(event.target.value)}
                    placeholder="Парольная фраза с другого устройства"
                    aria-label="Парольная фраза с другого устройства"
                    autoComplete="current-password"
                    spellCheck={false}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="notes-key-secondary"
                    onClick={() => void handleUnlock("passphrase")}
                    disabled={busy}
                  >
                    {busy ? "Восстанавливаем…" : "Восстановить по фразе"}
                  </button>
                </div>
              )}
              {backup && (
                <div className="notes-key-fields">
                  <input
                    type="text"
                    className="notes-key-input notes-key-mono"
                    value={recoveryInput}
                    onChange={(event) => setRecoveryInput(event.target.value)}
                    placeholder="Код восстановления"
                    aria-label="Код восстановления с другого устройства"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="notes-key-secondary"
                    onClick={() => void handleUnlock("recovery")}
                    disabled={busy}
                  >
                    Восстановить по коду
                  </button>
                </div>
              )}
              <div className="notes-key-fields">
                <input
                  type="text"
                  className="notes-key-input notes-key-mono"
                  value={legacyKey}
                  onChange={(event) => setLegacyKey(event.target.value)}
                  placeholder="Старый ключ (64 hex-символа)"
                  aria-label="Старый ключ другого устройства"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="notes-key-secondary"
                  onClick={() => void handleRestoreLegacy()}
                  disabled={busy}
                >
                  Восстановить по старому ключу
                </button>
              </div>
              <div className="notes-key-footer">
                <button type="button" className="notes-key-link" onClick={goBack} disabled={busy}>Назад</button>
              </div>
            </>
          )}

          {panel === "main" && !hasKey && (
            <>
              {statusBox}
              {errorBox}
              <div className="notes-key-footer">
                <button
                  type="button"
                  className="notes-key-primary"
                  onClick={() => setPanel(backup ? "unlock" : hasEncryptedRef.current ? "restore" : "setup")}
                >
                  Продолжить
                </button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
