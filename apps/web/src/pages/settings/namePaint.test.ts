import { describe, it, expect } from "vitest";
import { buildNameCss, parseNameCss, samePaint, toHexColor } from "./namePaint";

describe("namePaint", () => {
  it("parses an empty value as the theme paint", () => {
    expect(parseNameCss("")).toEqual({ mode: "theme" });
    expect(parseNameCss("   ")).toEqual({ mode: "theme" });
  });

  it("parses a solid colour", () => {
    expect(parseNameCss("color: #FF0000")).toEqual({ mode: "solid", color: "#ff0000" });
    expect(parseNameCss("font-weight: bold; color: rgb(0, 128, 255)")).toEqual({
      mode: "solid",
      color: "#0080ff",
    });
  });

  it("parses a gradient with an angle and two stops", () => {
    expect(parseNameCss("background-image: linear-gradient(115deg, #667eea, #764ba2)")).toEqual({
      mode: "gradient",
      angle: 115,
      stops: ["#667eea", "#764ba2"],
    });
  });

  it("parses legacy gradient shorthand and keeps three stops", () => {
    expect(
      parseNameCss(
        "background: linear-gradient(90deg, #22d3ee, #a78bfa, #f472b6); -webkit-background-clip: text; -webkit-text-fill-color: transparent",
      ),
    ).toEqual({ mode: "gradient", angle: 90, stops: ["#22d3ee", "#a78bfa", "#f472b6"] });
  });

  it("understands keyword directions", () => {
    expect(parseNameCss("background: linear-gradient(to right, #ff0000, #0000ff)")).toEqual({
      mode: "gradient",
      angle: 90,
      stops: ["#ff0000", "#0000ff"],
    });
    expect(parseNameCss("background: linear-gradient(to bottom, #ff0000, #0000ff)")).toMatchObject({
      mode: "gradient",
      angle: 180,
    });
  });

  it("normalizes angles to 0–359", () => {
    expect(parseNameCss("background: linear-gradient(-90deg, #ff0000, #0000ff)")).toMatchObject({ angle: 270 });
    expect(parseNameCss("background: linear-gradient(450deg, #ff0000, #0000ff)")).toMatchObject({ angle: 90 });
  });

  it("builds longhand gradient CSS with the text clip", () => {
    const css = buildNameCss({ mode: "gradient", angle: 45, stops: ["#111111", "#222222", "#333333"] });

    expect(css).toContain("background-image: linear-gradient(45deg, #111111, #222222, #333333)");
    expect(css).not.toMatch(/(?:^|;\s*)background:/);
    expect(css).toContain("-webkit-background-clip: text");
    expect(css).toContain("background-clip: text");
    expect(css).toContain("-webkit-text-fill-color: transparent");
  });

  it("round-trips a gradient through parse and build", () => {
    const paint = { mode: "gradient" as const, angle: 120, stops: ["#a78bfa", "#f472b6"] };
    expect(parseNameCss(buildNameCss(paint))).toEqual(paint);
  });

  it("converts hex and rgb values", () => {
    expect(toHexColor("#abc")).toBe("#aabbcc");
    expect(toHexColor("#A1B2C3")).toBe("#a1b2c3");
    expect(toHexColor("rgb(255, 0, 128)")).toBe("#ff0080");
    expect(toHexColor("red")).toBeNull();
  });

  it("compares paints", () => {
    expect(samePaint({ mode: "theme" }, { mode: "theme" })).toBe(true);
    expect(samePaint({ mode: "solid", color: "#ABC" }, { mode: "solid", color: "#abc" })).toBe(true);
    expect(
      samePaint(
        { mode: "gradient", angle: 90, stops: ["#fff", "#000"] },
        { mode: "gradient", angle: 90, stops: ["#fff", "#000"] },
      ),
    ).toBe(true);
    expect(samePaint({ mode: "solid", color: "#fff" }, { mode: "theme" })).toBe(false);
  });
});
