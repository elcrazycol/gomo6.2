import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { MessengerLightbox } from "./MessengerLightbox";
import type { Attachment } from "./types";

function makeAttachment(url: string, type: Attachment["type"] = "image"): Attachment {
  return {
    url,
    type,
    name: url,
    size: 1000,
    mime: type === "image" ? "image/jpeg" : "video/mp4",
    ...(type === "image" ? { meta: JSON.stringify({ width: 800, height: 600 }) } : {}),
  };
}

describe("MessengerLightbox", () => {
  const attachments = [makeAttachment("a.jpg"), makeAttachment("b.jpg"), makeAttachment("c.jpg")];

  it("renders a fullscreen dialog with counter and controls", () => {
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={vi.fn()} />);
    const dialog = document.body.querySelector(".msg-lightbox");
    expect(dialog).toBeInTheDocument();
    expect(document.body.querySelector(".msg-lightbox-counter")).toHaveTextContent("/ 3");
    expect(document.body.querySelector('[aria-label="Закрыть"]')).toBeInTheDocument();
    expect(document.body.querySelector('[aria-label="Скачать"]')).toBeInTheDocument();
    expect(document.body.querySelectorAll(".msg-lightbox-slide")).toHaveLength(3);
    expect(document.body.querySelectorAll(".msg-lightbox-thumbnail")).toHaveLength(3);
  });

  it("selects a photo from the thumbnail strip", () => {
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={vi.fn()} />);
    const thumbnails = document.body.querySelectorAll(".msg-lightbox-thumbnail");
    fireEvent.click(thumbnails[2]);
    expect(thumbnails[2]).toHaveAttribute("aria-current", "true");
  });

  it("closes via the close button", () => {
    const onClose = vi.fn();
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={onClose} />);
    fireEvent.click(document.body.querySelector('[aria-label="Закрыть"]')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes via Escape", () => {
    const onClose = vi.fn();
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("toggles the chrome on a stage tap instead of closing", () => {
    const onClose = vi.fn();
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={onClose} />);
    const stage = document.body.querySelector(".msg-lightbox")!;
    const topbar = () => document.body.querySelector(".msg-lightbox-topbar")!;

    fireEvent.click(stage);
    expect(topbar().className).toContain("is-hidden");
    fireEvent.click(stage);
    expect(topbar().className).not.toContain("is-hidden");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close when clicking a slide", () => {
    const onClose = vi.fn();
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={onClose} />);
    fireEvent.mouseDown(document.body.querySelector(".msg-lightbox-slide")!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers full-height edge zones instead of chevron buttons", () => {
    // Navigation itself is covered by Lightbox.test.tsx (embla is stubbed
    // there); this suite runs the real carousel, which never initialises in
    // jsdom. What matters here is the messenger wiring: no chevrons, edges on.
    render(<MessengerLightbox attachments={attachments} initialIndex={0} onClose={vi.fn()} />);
    expect(document.body.querySelector(".msg-lightbox-arrow")).toBeNull();
    expect(document.body.querySelector(".msg-lightbox-edge.prev")).toBeInTheDocument();
    expect(document.body.querySelector(".msg-lightbox-edge.next")).toBeInTheDocument();
  });
});
