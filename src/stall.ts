import type { Deps } from "./harness.ts";
import { tellLead } from "./inbox.ts";
import type { AgentStatus } from "./runtime/types.ts";
import type { Lane } from "./store-types.ts";

/** How long an open lane may go without progress (a screen change or a report) before the lead hears about it. */
export const STALL_MINUTES = 30;

/** Lines read from the pane: enough to see the current todo, few enough to stay cheap on every tick. */
const READ_LINES = 40;

/** Digits are dropped before comparing, so a spinner's elapsed-time counter is not mistaken for progress. */
const fingerprint = (screen: string): string => String(Bun.hash(screen.replace(/\d+/g, "#")));

/** The todo the agent shows as in progress, if the screen has one. */
const currentTodo = (lines: string[]): string | undefined =>
  lines.findLast((l) => /\bin[ _]progress\b|^\s*Now:/i.test(l))?.trim();

/**
 * One stall check per duty tick, after the status the tick already probed. A working pane whose screen has not changed
 * for STALL_MINUTES while its goal is active, or an idle pane resting on an open todo, is reported to the lead once
 * per stall as `[STALL <key>]` with the last five lines and the current todo. Any screen change or report ends it.
 */
export async function checkStall(d: Deps, lane: Lane, st: AgentStatus, goal: string | undefined): Promise<boolean> {
  if (st !== "working" && st !== "idle") return false;
  const screen = await d.runtimes
    .for(lane.sessionRef)
    .read(lane.sessionRef, READ_LINES)
    .catch(() => undefined);
  if (screen === undefined) return false;
  const now = d.now();
  const print = fingerprint(screen);
  if (lane.screenPrint !== print) {
    lane.screenPrint = print;
    lane.progressAt = now;
    delete lane.stallAlerted;
    d.store.saveLane(lane);
    return false;
  }
  const lastReport = lane.log.findLast((e) => e.kind === "report")?.at ?? 0;
  const since = Math.max(lane.progressAt ?? lane.createdAt, lastReport);
  const lines = screen.split("\n").filter((l) => l.trim() !== "");
  const todo = currentTodo(lines);
  const stalled = st === "working" ? goal === undefined || goal === "active" : todo !== undefined;
  const minutes = Math.floor((now - since) / 60_000);
  if (!stalled || lane.stallAlerted === true || minutes < STALL_MINUTES) return false;
  lane.stallAlerted = true;
  lane.log.push({ at: now, kind: "stuck", text: `no progress for ${minutes} min while ${st}` });
  d.store.saveLane(lane);
  await tellLead(
    d,
    [
      `[STALL ${lane.key}] no progress for ${minutes} min while ${st}`,
      `current todo: ${todo ?? "(none visible)"}`,
      "last lines:",
      ...lines.slice(-5),
    ].join("\n"),
    "duty",
  );
  return true;
}
