import { render, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageActionOverlay } from "./MessageActionOverlay";

const rect = (top: number, bottom: number, left = 0, right = 400) => ({
  top,
  bottom,
  left,
  right,
  width: right - left,
  height: bottom - top,
  x: left,
  y: top,
  toJSON: () => ({}),
}) as DOMRect;

function setup({ panelHeight = 190, barHeight = 38 }: { panelHeight?: number; barHeight?: number } = {}) {
  const portal = document.createElement("div");
  portal.className = "chat-panel";
  portal.getBoundingClientRect = () => rect(0, 800);
  const host = document.createElement("div");
  host.className = "message-bubble";
  host.getBoundingClientRect = () => rect(600, 660, 20, 300);
  portal.appendChild(host);
  document.body.appendChild(portal);

  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("msg-reaction-bar")) return barHeight;
    if (this.classList.contains("msg-action-panel")) return panelHeight;
    return 0;
  });
  return { portal, host };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("MessageActionOverlay", () => {
  it("places the flipped panel above the reaction bar with a gap, not underneath it", () => {
    const { portal, host } = setup({ panelHeight: 190, barHeight: 38 });
    render(
      <MessageActionOverlay
        hostEl={host}
        portalEl={portal}
        isMine={false}
        topSlot={<div className="msg-reaction-bar" />}
      >
        <div className="msg-action-panel" />
      </MessageActionOverlay>,
    );

    const panel = portal.querySelector<HTMLElement>(".msg-action-panel")!;
    // bubble 60 + panel 8 gap + reaction bar (38 + 6px gap above bubble)
    expect(panel.style.top).toBe("-242px");
  });

  it("places the flipped panel 8px above the bubble when there are no reactions", () => {
    const { portal, host } = setup({ panelHeight: 190 });
    render(
      <MessageActionOverlay hostEl={host} portalEl={portal} isMine={false}>
        <div className="msg-action-panel" />
      </MessageActionOverlay>,
    );

    const panel = portal.querySelector<HTMLElement>(".msg-action-panel")!;
    expect(panel.style.top).toBe("-198px");
  });
});
