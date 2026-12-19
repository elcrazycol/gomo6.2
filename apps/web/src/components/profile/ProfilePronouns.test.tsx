import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import {
  PRONOUNS_MAX_LENGTH,
  ProfilePronounsField,
  formatPronounsDisplay,
  sanitizePronounsDraft,
  validatePronouns,
} from "./ProfilePronouns";

describe("pronouns helpers", () => {
  it("accepts 2–3 slash-separated parts and normalizes spacing", () => {
    expect(validatePronouns("он / его")).toEqual({ valid: true, normalized: "он/его" });
    expect(validatePronouns("она/её/ей")).toEqual({ valid: true, normalized: "она/её/ей" });
    expect(validatePronouns("   ")).toEqual({ valid: true, normalized: "" });
  });

  it("rejects missing or excessive slashes, empty parts and bad characters", () => {
    expect(validatePronouns("он")).toMatchObject({ valid: false, error: "format" });
    expect(validatePronouns("он/его/ему/им")).toMatchObject({ valid: false, error: "format" });
    expect(validatePronouns("он/")).toMatchObject({ valid: false, error: "format" });
    expect(validatePronouns("он/<его>")).toMatchObject({ valid: false, error: "format" });
  });

  it("enforces the 15 code point limit", () => {
    const fifteen = "abcdefghij/klmn";
    expect(Array.from(fifteen)).toHaveLength(PRONOUNS_MAX_LENGTH);
    expect(validatePronouns(fifteen)).toEqual({ valid: true, normalized: fifteen });
    expect(validatePronouns("abcdefghij/klmno")).toMatchObject({ valid: false, error: "too_long" });
    expect(sanitizePronounsDraft("abcdefghij/klmnoXYZ")).toBe("abcdefghij/klmn");
  });

  it("formats the display value", () => {
    expect(formatPronounsDisplay("  он /  его  ")).toBe("он/его");
  });
});

describe("ProfilePronounsField", () => {
  it("clears the field with the clear button", () => {
    const onChange = vi.fn();
    render(<ProfilePronounsField value="он/его" onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "profile.pronounsClear" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("sanitizes input and shows the character counter", () => {
    const onChange = vi.fn();
    render(<ProfilePronounsField value="" onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("profile.pronouns"), {
      target: { value: "он/его\n" },
    });
    expect(onChange).toHaveBeenCalledWith("он/его");
    expect(screen.getByTestId("profile-pronouns-counter")).toHaveTextContent("0/15");
  });
});
