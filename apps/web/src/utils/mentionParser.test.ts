import { describe, expect, it } from "vitest";
import { splitTextMentions } from "./mentionParser";

describe("splitTextMentions", () => {
  it("returns a single text segment when there is no mention", () => {
    expect(splitTextMentions("hello world")).toEqual([{ type: "text", text: "hello world" }]);
  });

  it("splits @username and keeps trailing punctuation as text", () => {
    expect(splitTextMentions("hi @bob, how are you?")).toEqual([
      { type: "text", text: "hi " },
      { type: "mention", text: "@bob", username: "bob" },
      { type: "text", text: ", how are you?" },
    ]);
  });

  it("does not treat an email address as a mention", () => {
    expect(splitTextMentions("write to user@example.com")).toEqual([
      { type: "text", text: "write to user@example.com" },
    ]);
  });

  it("ignores too-short handles and doubled @", () => {
    expect(splitTextMentions("@ab @@bob")).toEqual([{ type: "text", text: "@ab @@bob" }]);
  });

  it("handles a mention at the very start and end", () => {
    expect(splitTextMentions("@alice")).toEqual([
      { type: "mention", text: "@alice", username: "alice" },
    ]);
    expect(splitTextMentions("ping @demo")).toEqual([
      { type: "text", text: "ping " },
      { type: "mention", text: "@demo", username: "demo" },
    ]);
  });

  it("supports punctuation before the mention", () => {
    expect(splitTextMentions("(@alice)")).toEqual([
      { type: "text", text: "(" },
      { type: "mention", text: "@alice", username: "alice" },
      { type: "text", text: ")" },
    ]);
  });
});


describe("underscored and long usernames", () => {
  it("keeps underscores inside the mention", () => {
    expect(splitTextMentions("привет @demo_echo_bot!")).toEqual([
      { type: "text", text: "привет " },
      { type: "mention", text: "@demo_echo_bot", username: "demo_echo_bot" },
      { type: "text", text: "!" },
    ]);
  });

  it("supports bot usernames up to 50 chars", () => {
    const name = "a".repeat(44) + "bot";
    expect(splitTextMentions(`@${name}`)).toEqual([
      { type: "mention", text: `@${name}`, username: name },
    ]);
  });
});
