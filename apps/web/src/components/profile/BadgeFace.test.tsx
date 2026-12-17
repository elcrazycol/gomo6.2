import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Trophy } from "@/utils/trophies";
import { BadgeFace } from "./BadgeFace";

function makeTrophy(overrides: Partial<Trophy> = {}): Trophy {
  return {
    key: "a:a1:1",
    kind: "milestone",
    groupKey: "entries",
    icon: "sparkles",
    artUrl: null,
    level: 1,
    maxLevel: 1,
    name: "Тест",
    description: "Описание",
    ownerShare: 50,
    tier: "common",
    ...overrides,
  };
}

describe("BadgeFace", () => {
  it("shows uploaded badge artwork as-is, without clipping it into the fallback hexagon", () => {
    const { container } = render(
      <BadgeFace trophy={makeTrophy({ customArtUrl: "/storage/v1/object/awards/entries/lvl1.webp" })} />,
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/storage/v1/object/awards/entries/lvl1.webp");
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("clipPath")).toBeNull();
  });

  it("falls back to the vector icon when no artwork is uploaded", () => {
    const { container } = render(<BadgeFace trophy={makeTrophy()} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).toBeTruthy();
  });
});
