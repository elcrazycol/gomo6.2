import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotesSettingsDialog } from "./NotesSettingsDialog";
import { messengerApi } from "@/services/messengerApi";

const mocks = vi.hoisted(() => ({
  clearNotesKey: vi.fn(),
  createNotesKeyBackup: vi.fn(),
  decryptNoteWithRawKey: vi.fn(),
  exportNotesKey: vi.fn(),
  hasNotesKey: vi.fn(),
  importNotesKey: vi.fn(),
  notesKeyBackupFingerprint: vi.fn(),
  notesKeyFingerprint: vi.fn(),
  rewrapNotesKeyPassphrase: vi.fn(),
  rewrapNotesRecovery: vi.fn(),
  unwrapNotesKeyBackup: vi.fn(),
  loadMessages: vi.fn().mockResolvedValue(undefined),
  loadConversations: vi.fn().mockResolvedValue([]),
  reencryptNotesWithActiveKey: vi.fn().mockResolvedValue({ migrated: 0, stillLocked: 0 }),
}));

vi.mock("@/utils/notesCrypto", () => ({
  clearNotesKey: mocks.clearNotesKey,
  createNotesKeyBackup: mocks.createNotesKeyBackup,
  decryptNoteWithRawKey: mocks.decryptNoteWithRawKey,
  exportNotesKey: mocks.exportNotesKey,
  hasNotesKey: mocks.hasNotesKey,
  importNotesKey: mocks.importNotesKey,
  isValidRecoveryCode: (code: string) => code.replace(/[^0-9a-f]/gi, "").length === 40,
  NOTES_LOCKED: "LOCKED",
  NOTES_MARKER_PREFIX: "e2enote1:",
  notesKeyBackupFingerprint: mocks.notesKeyBackupFingerprint,
  notesKeyFingerprint: mocks.notesKeyFingerprint,
  rewrapNotesKeyPassphrase: mocks.rewrapNotesKeyPassphrase,
  rewrapNotesRecovery: mocks.rewrapNotesRecovery,
  unwrapNotesKeyBackup: mocks.unwrapNotesKeyBackup,
}));

vi.mock("@/services/messengerApi", () => ({
  messengerApi: {
    getNotesKey: vi.fn(),
    putNotesKey: vi.fn(),
    getMessages: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/stores/messengerStore", () => ({
  useMessengerStore: {
    getState: () => ({
      messages: [],
      loadMessages: mocks.loadMessages,
      loadConversations: mocks.loadConversations,
      reencryptNotesWithActiveKey: mocks.reencryptNotesWithActiveKey,
    }),
  },
}));

const BACKUP = "e2ekey1:backup";

describe("NotesSettingsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasNotesKey.mockReturnValue(false);
    mocks.exportNotesKey.mockResolvedValue(null);
    mocks.importNotesKey.mockResolvedValue(true);
    mocks.notesKeyFingerprint.mockResolvedValue("aaaaaaaa");
    mocks.notesKeyBackupFingerprint.mockReturnValue(null);
    mocks.unwrapNotesKeyBackup.mockResolvedValue(null);
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: null });
    vi.mocked(messengerApi.putNotesKey).mockResolvedValue({ saved: true });
  });

  it("sets a passphrase and shows the recovery code once", async () => {
    mocks.createNotesKeyBackup.mockResolvedValue({
      payload: BACKUP,
      recoveryCode: "aaaa-bbbb-cccc-dddd-eeee-ffff-0000-1111-2222-3333",
    });
    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);

    await waitFor(() => expect(screen.getByLabelText("Парольная фраза")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Парольная фраза"), { target: { value: "my long passphrase" } });
    fireEvent.change(screen.getByLabelText("Повтори парольную фразу"), { target: { value: "my long passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "Защитить парольной фразой" }));

    await waitFor(() => expect(mocks.createNotesKeyBackup).toHaveBeenCalledWith("my long passphrase"));
    expect(messengerApi.putNotesKey).toHaveBeenCalledWith(BACKUP);
    expect(screen.getByLabelText("Код восстановления")).toHaveTextContent(
      "aaaa-bbbb-cccc-dddd-eeee-ffff-0000-1111-2222-3333",
    );
    fireEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(screen.getByText("Защищено парольной фразой")).toBeInTheDocument();
  });

  it("unlocks notes with a passphrase, imports the key and reloads messages", async () => {
    mocks.hasNotesKey.mockReturnValue(false);
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });
    mocks.unwrapNotesKeyBackup.mockResolvedValue("ab".repeat(32));

    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);

    await waitFor(() => expect(screen.getByLabelText("Парольная фраза")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Парольная фраза"), { target: { value: "my long passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "Открыть" }));

    await waitFor(() =>
      expect(mocks.unwrapNotesKeyBackup).toHaveBeenCalledWith(BACKUP, "my long passphrase", "passphrase"),
    );
    expect(mocks.importNotesKey).toHaveBeenCalledWith("ab".repeat(32));
    expect(mocks.loadMessages).toHaveBeenCalledWith("notes-1");
    expect(await screen.findByText("Заметки открыты")).toBeInTheDocument();
  });

  it("shows the conflict action when notes are encrypted with another key", async () => {
    mocks.hasNotesKey.mockReturnValue(true);
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });
    mocks.notesKeyFingerprint.mockResolvedValue("aaaaaaaa");
    mocks.notesKeyBackupFingerprint.mockReturnValue("bbbbbbbb");

    render(
      <NotesSettingsDialog
        open
        onOpenChange={vi.fn()}
        conversationId="notes-1"
        lockedCount={3}
        hasEncryptedNotes
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("3 заметок зашифрованы другим ключом")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Восстановить и перешифровать" }));
    expect(screen.getByLabelText("Парольная фраза с другого устройства")).toBeInTheDocument();
  });

  it("requires the current passphrase before changing the passphrase", async () => {
    mocks.hasNotesKey.mockReturnValue(true);
    mocks.exportNotesKey.mockResolvedValue("ab".repeat(32));
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });

    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);

    await waitFor(() => expect(screen.getByText("Защищено парольной фразой")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Сменить парольную фразу" }));
    expect(screen.getByLabelText("Текущая парольная фраза")).toBeInTheDocument();

    mocks.unwrapNotesKeyBackup.mockResolvedValueOnce(null);
    fireEvent.change(screen.getByLabelText("Текущая парольная фраза"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить" }));
    expect(await screen.findByText("Неверная текущая парольная фраза")).toBeInTheDocument();
    // The change form must not open before a successful verification.
    expect(screen.queryByLabelText("Повтори парольную фразу")).not.toBeInTheDocument();

    mocks.unwrapNotesKeyBackup.mockResolvedValueOnce("ab".repeat(32));
    fireEvent.change(screen.getByLabelText("Текущая парольная фраза"), { target: { value: "right-passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(screen.getByLabelText("Повтори парольную фразу")).toBeInTheDocument());
    expect(mocks.unwrapNotesKeyBackup).toHaveBeenLastCalledWith(BACKUP, "right-passphrase", "passphrase");
  });

  it("requires verification before rotating the recovery code", async () => {
    mocks.hasNotesKey.mockReturnValue(true);
    mocks.exportNotesKey.mockResolvedValue("ab".repeat(32));
    mocks.unwrapNotesKeyBackup.mockResolvedValue("ab".repeat(32));
    mocks.rewrapNotesRecovery.mockResolvedValue({
      payload: "e2ekey1:rotated",
      recoveryCode: "new-recovery-code",
    });
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });
    vi.mocked(messengerApi.putNotesKey).mockResolvedValue({ saved: true });

    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);

    await waitFor(() => expect(screen.getByText("Защищено парольной фразой")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Новый код восстановления" }));
    expect(mocks.rewrapNotesRecovery).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Текущая парольная фраза"), { target: { value: "right-passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить" }));

    await waitFor(() => expect(mocks.rewrapNotesRecovery).toHaveBeenCalledWith(BACKUP));
    expect(messengerApi.putNotesKey).toHaveBeenCalledWith("e2ekey1:rotated");
    expect(await screen.findByText("new-recovery-code")).toBeInTheDocument();
  });

  it("requires verification before forgetting the key on this device", async () => {
    mocks.hasNotesKey.mockReturnValue(true);
    mocks.exportNotesKey.mockResolvedValue("ab".repeat(32));
    mocks.unwrapNotesKeyBackup.mockResolvedValue("ab".repeat(32));
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });

    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);

    await waitFor(() => expect(screen.getByText("Защищено парольной фразой")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Забыть ключ на этом устройстве" }));
    expect(mocks.clearNotesKey).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Текущая парольная фраза"), { target: { value: "right-passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(mocks.clearNotesKey).toHaveBeenCalledOnce());
    expect(await screen.findByText("Ключ удалён с этого устройства")).toBeInTheDocument();
  });

  it("verifies with the recovery code as an alternative", async () => {
    mocks.hasNotesKey.mockReturnValue(true);
    mocks.exportNotesKey.mockResolvedValue("ab".repeat(32));
    mocks.unwrapNotesKeyBackup.mockResolvedValue("ab".repeat(32));
    vi.mocked(messengerApi.getNotesKey).mockResolvedValue({ payload: BACKUP });

    render(<NotesSettingsDialog open onOpenChange={vi.fn()} conversationId="notes-1" />);
    await waitFor(() => expect(screen.getByText("Защищено парольной фразой")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Сменить парольную фразу" }));
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить кодом восстановления" }));
    fireEvent.change(screen.getByLabelText("Текущий код восстановления"), {
      target: { value: "aaaa-bbbb-cccc-dddd-eeee-ffff-0000-1111-2222-3333" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить" }));
    await waitFor(() =>
      expect(mocks.unwrapNotesKeyBackup).toHaveBeenLastCalledWith(
        BACKUP,
        "aaaa-bbbb-cccc-dddd-eeee-ffff-0000-1111-2222-3333",
        "recovery",
      ),
    );
    await waitFor(() => expect(screen.getByLabelText("Повтори парольную фразу")).toBeInTheDocument());
  });
});
