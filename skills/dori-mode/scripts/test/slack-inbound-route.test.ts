import { expect, test } from "bun:test";

import { type Inbound, routeInbound } from "../src/messenger/slack-inbound.ts";

const at = (source: Inbound["source"], ts: string): Inbound => ({ source, channel: "C", ts });

test("with a rest sink, DMs and mentions stay on stdout and thread chatter goes to the sink", () => {
  const out: string[] = [];
  const rest: string[] = [];
  const route = routeInbound(
    (l) => out.push(l),
    (l) => rest.push(l),
  );
  const burst = Array.from({ length: 27 }, (_, n) => at("own-thread", `1.${n}`));
  for (const i of [...burst, at("namecall", "2.0"), at("dm", "3.0"), at("mention", "4.0")]) route(i);
  expect(out.map((l) => l.split(" ")[1])).toEqual(["dm", "mention"]);
  expect(rest).toHaveLength(28);
});

test("without a rest sink every line goes to stdout", () => {
  const out: string[] = [];
  const route = routeInbound((l) => out.push(l));
  for (const i of [at("own-thread", "1.0"), at("dm", "2.0")]) route(i);
  expect(out).toHaveLength(2);
});
