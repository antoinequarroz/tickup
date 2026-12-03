import { describe, expect, it } from "vitest";
import { boardIds, boardPreviewUrl, boardUrl } from "./stickup";

describe("tableaux StickUp dans un ticket", () => {
  const base = "https://stickup.postmelo.ch/";

  it("trouve les tableaux liés, dans l'ordre, sans doublon", () => {
    const text = "Voir https://stickup.postmelo.ch/b/abc_123-XY et [la rétro](https://stickup.postmelo.ch/b/retro42).\nDepuis le tableau « Rétro » de StickUp.\nhttps://stickup.postmelo.ch/b/abc_123-XY";
    expect(boardIds(text, base)).toEqual(["abc_123-XY", "retro42"]);
  });

  it("ignore les autres adresses, et rien sans STICKUP_URL", () => {
    expect(boardIds("https://ailleurs.ch/b/abcdef https://stickup.postmelo.ch.evil.ch/b/abcdef", base)).toEqual([]);
    expect(boardIds("https://stickup.postmelo.ch/b/abcdef", "")).toEqual([]);
  });

  it("fait les adresses du tableau et de son aperçu", () => {
    expect(boardUrl(base, "abc")).toBe("https://stickup.postmelo.ch/b/abc");
    expect(boardPreviewUrl(base, "abc")).toBe("https://stickup.postmelo.ch/api/boards/abc/preview");
  });
});
