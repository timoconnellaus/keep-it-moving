import { describe, expect, it } from "vitest";
import { EMBED_TOKEN, newLinkToken } from "../src/server/embeds.js";

describe("a link's token", () => {
  it("begins and ends with a letter or a digit, so a link made from the address holds all of it", () => {
    // About one draw in 32 would end in "-" or "_" otherwise.
    for (let draw = 0; draw < 2_000; draw++) {
      const token = newLinkToken();
      expect(token).toMatch(EMBED_TOKEN);
      expect(token).toMatch(/^[A-Za-z0-9].*[A-Za-z0-9]$/);
    }
  });
});
