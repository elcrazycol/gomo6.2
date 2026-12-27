import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "sonner";

import { ProfileFieldReportMenu } from "./ProfileFieldReportMenu";
import { resetReportedTargets } from "@/components/moderation/reportState";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const mockRawRequest = vi.fn();
vi.mock("@/integrations/api/client", () => ({
  apiClient: { rawRequest: (...args: any[]) => mockRawRequest(...args) },
}));

describe("ProfileFieldReportMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReportedTargets();
  });

  it("opens the field report dialog and submits a profile_bio target", async () => {
    mockRawRequest.mockResolvedValue({ success: true, data: {} });
    const userId = "550e8400-e29b-41d4-a716-446655440000";
    render(<ProfileFieldReportMenu field="bio" userId={userId} fieldLabel="описание профиля" />);

    await userEvent.click(screen.getByRole("button", { name: "Пожаловаться на описание профиля" }));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Пожаловаться на описание профиля" }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Пожаловаться на описание профиля");

    await userEvent.click(screen.getByRole("button", { name: "Оскорбления" }));
    await userEvent.type(
      screen.getByPlaceholderText("Опишите проблему подробнее…"),
      "Описание содержит оскорбительный текст в адрес других",
    );
    await userEvent.click(screen.getByRole("button", { name: "Отправить жалобу" }));

    await waitFor(() => {
      expect(mockRawRequest).toHaveBeenCalledWith(
        "/api/v1/moderation/reports",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            target_type: "profile_bio",
            target_id: userId,
            category: "abuse",
            reason: "Описание содержит оскорбительный текст в адрес других",
          }),
        }),
      );
      expect(toast.success).toHaveBeenCalledWith("Жалоба отправлена. Спасибо!");
    });
  });

  it("marks an already reported field as reported in the menu", async () => {
    mockRawRequest.mockResolvedValue({ success: true, data: {} });
    render(<ProfileFieldReportMenu field="username" userId="user-1" fieldLabel="юзернейм" />);

    await userEvent.click(screen.getByRole("button", { name: "Пожаловаться на юзернейм" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Пожаловаться на юзернейм" }));
    await userEvent.type(
      screen.getByPlaceholderText("Опишите проблему подробнее…"),
      "Неподходящий юзернейм, выглядящий как реклама",
    );
    await userEvent.click(screen.getByRole("button", { name: "Отправить жалобу" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    await userEvent.click(screen.getByRole("button", { name: "Пожаловаться на юзернейм" }));
    await screen.findByRole("menuitem", { name: "Вы уже пожаловались" });
    expect(screen.getByRole("menuitem", { name: "Вы уже пожаловались" })).toHaveAttribute("aria-disabled", "true");
  });
});
