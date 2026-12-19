import { expect, test } from "bun:test";

import { type Inbound, splitInbound } from "../src/messenger/slack-inbound.ts";

const at = (source: Inbound["source"], ts: string): Inbound => ({ source, channel: "C", ts });

test("a DM or mention lands in the priority stream even when a burst of thread replies precedes it", () => {
  const burst = Array.from({ length: 27 }, (_, n) => at("own-thread", `1.${n}`));
  const dm = { source: "unread" as const, channel: "D1", ts: "" };
  const { priority, rest } = splitInbound([...burst, at("threads-view", "2.0"), dm]);
  expect(priority).toEqual([dm]);
  expect(rest.map((i) => i.ts)).toEqual([...burst.map((i) => i.ts), "2.0"]);
});
