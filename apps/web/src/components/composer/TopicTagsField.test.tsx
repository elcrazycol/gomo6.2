import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({
    tags: [
      { id: "1", slug: "meme", name: "meme" },
      { id: "2", slug: "art", name: "art" },
      { id: "3", slug: "news", name: "news" },
    ],
    aliases: [
      { slug: "мемы", name: "мемы", target_id: "1", target_slug: "meme", target_name: "meme" },
    ],
    blocked: ["spam"],
  }),
  invalidateTagsCatalog: vi.fn(),
}));

import { TopicTagsField } from "./TopicTagsField";
import { MAX_TOPIC_TAGS, type SelectedTag } from "@/utils/tags";

const Harness = ({ initial = [] }: { initial?: SelectedTag[] }) => {
  const [tags, setTags] = useState<SelectedTag[]>(initial);
  return <TopicTagsField value={tags} onChange={setTags} />;
};

describe("TopicTagsField", () => {
  it("suggests trusted tags and adds the picked one on Enter", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText("Добавить тег");

    await user.click(input);
    await user.type(input, "me");
    expect(await screen.findByText("#meme", { selector: "button span" })).toBeInTheDocument();
    await user.keyboard("{Enter}");

    expect(screen.getByText("#meme")).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("resolves aliases to their trusted target and creates grey tags on comma", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText("Добавить тег");

    await user.type(input, "мемы{Enter}");
    await user.type(input, "кот,");

    expect(screen.getByText("#meme")).toBeInTheDocument();
    const pending = screen.getByText("#кот");
    expect(pending.closest("[title]")).toHaveAttribute(
      "title",
      "Тег на проверке — станет доступен в поиске после одобрения",
    );
  });

  it("skips blocked tags and duplicates, and removes the last chip on Backspace", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText("Добавить тег");

    await user.type(input, "spam{Enter}");
    expect(screen.queryByText("#spam")).toBeNull();

    await user.type(input, "art{Enter}");
    await user.type(input, "art{Enter}");
    expect(screen.getAllByText("#art")).toHaveLength(1);

    await user.keyboard("{Backspace}");
    await user.tab();
    expect(screen.queryByText("#art")).toBeNull();
  });

  it("commits a pending tag on blur", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText("Добавить тег");

    await user.type(input, "кот");
    await user.tab();
    expect(screen.getByText("#кот")).toBeInTheDocument();
  });

  it("caps the list at the limit and shows the counter", () => {
    const five: SelectedTag[] = [
      { slug: "a", name: "a", trusted: false },
      { slug: "b", name: "b", trusted: false },
      { slug: "c", name: "c", trusted: false },
      { slug: "d", name: "d", trusted: false },
      { slug: "e", name: "e", trusted: false },
    ];
    expect(five).toHaveLength(MAX_TOPIC_TAGS);
    render(<Harness initial={five} />);
    expect(screen.getByLabelText("Добавить тег")).toBeDisabled();
    expect(screen.getByPlaceholderText("Максимум тегов")).toBeInTheDocument();
    expect(screen.getByText(`${MAX_TOPIC_TAGS}/${MAX_TOPIC_TAGS}`)).toBeInTheDocument();
  });
});
