import { describe, expect, it } from "vitest";
import { guessFirstName, parseEmailList } from "@/lib/email-list";

describe("parseEmailList", () => {
  it("splits on commas, spaces and new lines, lowercases and dedupes", () => {
    const r = parseEmailList("Alice@Example.com, bob@example.com\ncarol@example.com; alice@example.com");
    expect(r.valid).toEqual(["alice@example.com", "bob@example.com", "carol@example.com"]);
    expect(r.invalid).toEqual([]);
  });

  it("keeps malformed addresses apart and ignores stray words", () => {
    const r = parseEmailList("good@x.com bad@ nope <dan@x.com>");
    expect(r.valid).toEqual(["good@x.com", "dan@x.com"]);
    expect(r.invalid).toEqual(["bad@"]);
  });
});

describe("guessFirstName", () => {
  it("uses the first word of the mailbox", () => {
    expect(guessFirstName("asha.verma@x.com")).toBe("Asha");
    expect(guessFirstName("RAHUL_k92@x.com")).toBe("Rahul");
    expect(guessFirstName("123@x.com")).toBe("");
  });
});
