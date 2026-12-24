import { describe, expect, test } from "bun:test";
import { dutyTick } from "../src/duty.ts";
import { report, startLane } from "../src/lanes.ts";
import { setup } from "./harness-setup.ts";

const stallAt = (received: string[]): string[] => received.filter((m) => m.includes("[STALL "));

const screen = (spinner: string) =>
  ["intro", "a", "b", "c", "d", "- [ ] Find Sentry access (in progress)", `Working... ${spinner}`].join("\n");

describe("a lane that stops making progress without saying so", () => {
  test("a working pane with an unchanged screen is reported once after thirty minutes, with its last lines and todo", async () => {
    const { w, d, lead, brief } = setup();
    const lane = await startLane(d, "quiet", brief, { group: "w1" });
    const pane = w.panes.get(lane.paneId)!;
    pane.status = "working";
    const at = async (min: number) => {
      w.clock = lane.createdAt + min * 60_000;
      pane.screen = screen(`${min}m 12s`);
      return dutyTick(d);
    };

    expect(await at(0)).toEqual([]);
    expect(await at(29)).toEqual([]);
    expect(stallAt(lead.received)).toEqual([]);
    expect(await at(31)).toContainEqual({ lane: "quiet", action: "stall" });
    const [msg] = stallAt(lead.received);
    expect(msg).toContain("[STALL quiet] no progress for 31 min while working");
    expect(msg).toContain("current todo: - [ ] Find Sentry access (in progress)");
    expect(msg!.split("\n").slice(-5)[0]).toBe("b");
    expect(msg).not.toContain("intro");

    expect(await at(120)).toEqual([]);
    expect(stallAt(lead.received)).toHaveLength(1);
    expect(pane.received).toEqual([]);
  });

  test("a changing screen or a report is progress, and a new stall is reported again", async () => {
    const { w, d, lead, brief } = setup();
    const lane = await startLane(d, "moving", brief, { group: "w1" });
    const pane = w.panes.get(lane.paneId)!;
    pane.status = "working";
    for (let min = 0; min <= 90; min += 10) {
      w.clock = lane.createdAt + min * 60_000;
      pane.screen = `step ${"x".repeat(min)}`;
      expect(await dutyTick(d)).toEqual([]);
    }
    w.clock += 25 * 60_000;
    await report(d, "moving", "half way", "working");
    w.clock += 25 * 60_000;
    expect(await dutyTick(d)).toEqual([]);
    w.clock += 10 * 60_000;
    expect(await dutyTick(d)).toContainEqual({ lane: "moving", action: "stall" });
    pane.screen = "something new";
    expect(await dutyTick(d)).toEqual([]);
    w.clock += 31 * 60_000;
    expect(await dutyTick(d)).toContainEqual({ lane: "moving", action: "stall" });
    expect(stallAt(lead.received)).toHaveLength(2);
  });

  test("an idle pane is reported only while it shows an open todo", async () => {
    const { w, d, lead, brief } = setup();
    const todo = await startLane(d, "todo", brief, { group: "w1" });
    const done = await startLane(d, "clear", brief, { group: "w1" });
    for (const [lane, text] of [
      [todo, screen("")],
      [done, "all finished"],
    ] as const)
      Object.assign(w.panes.get(lane.paneId)!, { status: "idle", screen: text });
    w.clock = todo.createdAt;
    await dutyTick(d);
    w.clock += 31 * 60_000;
    const events = await dutyTick(d);
    expect(events).toContainEqual({ lane: "todo", action: "stall" });
    expect(events).not.toContainEqual({ lane: "clear", action: "stall" });
    expect(stallAt(lead.received)[0]).toContain("while idle");
  });

  test("a lane that reported WAITING is left alone", async () => {
    const { w, d, lead, brief } = setup();
    const lane = await startLane(d, "parked", brief, { group: "w1" });
    await report(d, "parked", "WAITING: CI", "waiting");
    const pane = w.panes.get(lane.paneId)!;
    pane.status = "working";
    pane.screen = screen("");
    w.clock = lane.createdAt;
    await dutyTick(d);
    w.clock += 90 * 60_000;
    expect(await dutyTick(d)).toEqual([]);
    expect(stallAt(lead.received)).toEqual([]);
  });
});
