import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  FLAIR_MAX_LENGTH,
  ProfileFlair,
  ProfileFlairField,
  countFlairCodePoints,
  normalizeFlairText,
  sanitizeFlairDraft,
} from "./ProfileFlair";

function ControlledField({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <ProfileFlairField value={value} onChange={setValue} />;
}

describe("ProfileFlair helpers", () => {
  it("counts Unicode code points rather than UTF-16 code units", () => {
    expect("🔥".length).toBe(2);
    expect(countFlairCodePoints("🔥💀")).toBe(2);
    expect(sanitizeFlairDraft("🔥".repeat(105))).toBe("🔥".repeat(FLAIR_MAX_LENGTH));
  });

  it("normalizes newlines, control characters and extra spaces", () => {
    expect(sanitizeFlairDraft("шиз\n\tтреда")).toBe("шиз треда");
    expect(normalizeFlairText("  главный\n\tшиз   треда  ")).toBe("главный шиз треда");
    expect(normalizeFlairText("   \n\t  ")).toBe("");
  });
});

describe("ProfileFlair", () => {
  it("renders nothing when flair is empty or null", () => {
    const { container, rerender } = render(<ProfileFlair flair={null} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<ProfileFlair flair="   " />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders normalized flair pill and supports click handler in edit preview", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<ProfileFlair flair="  постироничный   легенда  " onClick={onClick} />);

    const el = screen.getByTestId("profile-flair");
    expect(el).toHaveTextContent("постироничный легенда");
    expect(el).toHaveAttribute("dir", "auto");

    await user.click(el);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("ProfileFlairField", () => {
  it("updates counter in code points, strips newlines, caps at 100 and clears", async () => {
    const user = userEvent.setup();
    render(<ControlledField initial="" />);

    const input = screen.getByRole("textbox");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("0/100");

    fireEvent.change(input, { target: { value: "шиз треда 🔥" } });
    expect(input).toHaveValue("шиз треда 🔥");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("11/100");

    fireEvent.change(input, { target: { value: "я".repeat(120) } });
    expect(input).toHaveValue("я".repeat(100));
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("100/100");

    await user.click(screen.getByRole("button", { name: /Очистить флейр|Clear flair/i }));
    expect(input).toHaveValue("");
    expect(screen.getByTestId("profile-flair-counter")).toHaveTextContent("0/100");
  });
});
