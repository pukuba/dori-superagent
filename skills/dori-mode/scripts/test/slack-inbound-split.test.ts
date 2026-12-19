import { expect, test } from "bun:test";

import { type Inbound, writeInbound } from "../src/messenger/slack-inbound.ts";

const at = (source: Inbound["source"], ts: string): Inbound => ({ source, channel: "C", ts });
const burst = Array.from({ length: 27 }, (_, n) => at("own-thread", `1.${n}`));
const dm: Inbound = { source: "unread", channel: "D1", ts: "" };
const poll = [...burst, at("threads-view", "2.0"), dm];
const kind = (l: string) => l.split(" ")[1];

test("with --rest-to, a DM after a burst of thread replies is the only stdout line and the replies go to the file", () => {
  const out: string[] = [];
  const file: string[] = [];
  writeInbound(
    poll,
    (l) => out.push(l),
    (t) => file.push(t),
  );
  expect(out.map(kind)).toEqual(["unread"]);
  expect(file).toHaveLength(1);
  expect(file[0]?.trimEnd().split("\n").map(kind)).toEqual([...burst.map(() => "own-thread"), "threads-view"]);
});

test("without --rest-to every line reaches stdout, the DM first", () => {
  const out: string[] = [];
  writeInbound(poll, (l) => out.push(l));
  expect(out).toHaveLength(29);
  expect(kind(out[0] ?? "")).toBe("unread");
});

test("a tick with no thread replies writes nothing to the file", () => {
  const file: string[] = [];
  writeInbound(
    [dm],
    () => {},
    (t) => file.push(t),
  );
  expect(file).toEqual([]);
});

test("a failed file write prints the replies on stdout instead of dropping them", () => {
  const out: string[] = [];
  writeInbound(
    poll,
    (l) => out.push(l),
    () => {
      throw new Error("EACCES");
    },
  );
  expect(out.filter((l) => l.startsWith("INBOUND"))).toHaveLength(29);
  expect(out.some((l) => l.startsWith("WARN --rest-to: EACCES"))).toBe(true);
});
