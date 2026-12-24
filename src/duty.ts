import { DeliveryUncertain, failureDetail } from "./delivery.ts";
import { type Deps, prompt } from "./harness.ts";
import { runHook } from "./hooks.ts";
import { flushInbox, sendOrThrow, tellLead } from "./inbox.ts";
import { Refusal } from "./refusal.ts";
import { refText } from "./refs.ts";
import { checkStall } from "./stall.ts";
import type { Lane } from "./store-types.ts";

export const NUDGE_MINUTES = [10, 20, 40] as const;

/**
 * How long a pane may sit in `blocked` or `error` before the duty loop tells the lead. The first nudge is the duty
 * loop's first reaction to an idle lane, so the same ten minutes is its first reaction to a stall nobody is watching.
 */
const STUCK_MINUTES = NUDGE_MINUTES[0];

export type DutyEvent = { lane?: string; pane?: string; action: string; detail?: string };

/** An open lane the duty loop watches; a lane being migrated is left alone (no nudge, no lost, no activity stamp). */
const watched = (lane: Lane): boolean =>
  (lane.status === "working" || lane.status === "waiting") && lane.migration !== true;

/** One proactive pass: flush inboxes of panes that became idle, nudge silent lanes, escalate, detect lost panes. */
export async function dutyTick(d: Deps): Promise<DutyEvent[]> {
  // Kill switch: a stopped duty loop delivers, nudges and escalates nothing. Queued messages wait for the resume.
  const stop = d.store.stop("duty");
  if (stop) return [{ action: "stopped", detail: stop.reason }];
  const events: DutyEvent[] = [];
  for (const ref of d.store.inboxPanes()) {
    const paneId = refText(ref);
    try {
      const result = await flushInbox(d, ref);
      // flushInbox follows a `.forward` marker; the counts are read where the entries live now.
      const at = d.store.forwardOf(ref) ?? ref;
      if (result === "delivered") events.push({ pane: paneId, action: "flushed" });
      if (result === "no-agent") {
        events.push({
          pane: paneId,
          action: "inbox-held",
          detail: `no agent in front; ${d.store.queued(at).length} message(s) kept`,
        });
      }
      // Held after an ambiguous delivery (#89): shown on every pass, resent never; the lead was told once.
      const held = d.store.queued(at).filter((m) => m.attempt?.state === "ambiguous").length;
      if (held > 0)
        events.push({ pane: paneId, action: "delivery-ambiguous", detail: `${held} message(s) held, not resent` });
    } catch (e) {
      // One pane's failed delivery must never kill the loop for every other pane and lane.
      if (e instanceof Refusal) events.push({ pane: paneId, action: "inbox-target-gone" });
      else if (e instanceof DeliveryUncertain && !e.typed)
        events.push({ pane: paneId, action: "delivery-ambiguous", detail: failureDetail(e) });
      else events.push({ pane: paneId, action: "flush-failed", detail: failureDetail(e) });
    }
  }
  for (const listed of d.store.lanes()) {
    if (!watched(listed)) continue;
    try {
      const { status: st, goal } = await d.runtimes.for(listed.sessionRef).probe(listed.sessionRef);
      // Re-read right before deciding and saving: a report, a READY or a migration may have landed during the probe.
      const lane = d.store.lane(listed.key);
      if (lane === undefined || !watched(lane) || lane.sessionRef.id !== listed.sessionRef.id) continue;
      const now = d.now();
      if (st === "gone") {
        lane.status = "lost";
        lane.log.push({ at: now, kind: "lost", text: "pane disappeared without READY" });
        d.store.saveLane(lane);
        void runHook(d, "onLost", { key: lane.key, text: "pane disappeared without READY", evidence: "" });
        await tellLead(d, `[LOST ${lane.key}] pane ${refText(lane.sessionRef)} closed without a final answer`, "duty");
        events.push({ lane: lane.key, action: "lost" });
        continue;
      }
      // Any status but blocked/error ends the stall, so a later one is reported again.
      const endsStall = st !== "blocked" && st !== "error" && lane.blockedSince !== undefined;
      if (endsStall) {
        delete lane.blockedSince;
        delete lane.blockedAlerted;
      }
      // A lane that reported WAITING already named its blocker; any other open lane is checked for silent stalls.
      if (lane.status === "working" && (await checkStall(d, lane, st, goal)))
        events.push({ lane: lane.key, action: "stall" });
      if (st === "working") {
        lane.lastActivityAt = now;
        d.store.saveLane(lane);
        continue;
      }
      if (endsStall) d.store.saveLane(lane);
      if (st === "blocked" || st === "error") {
        // A pane resting in blocked/error wants a person. Nothing is typed into it, so nothing would ever move it;
        // the lead hears about it once per stall, after STUCK_MINUTES, and never for a lane that already said WAITING.
        if (lane.status === "waiting") continue;
        if (lane.blockedSince === undefined) {
          lane.blockedSince = now;
          d.store.saveLane(lane);
        }
        const stalledMin = Math.floor((now - lane.blockedSince) / 60_000);
        if (lane.blockedAlerted === true || stalledMin < STUCK_MINUTES) continue;
        lane.blockedAlerted = true;
        lane.log.push({ at: now, kind: "stuck", text: `${st} for ${stalledMin} min` });
        d.store.saveLane(lane);
        await tellLead(
          d,
          `[STUCK ${lane.key}] ${refText(lane.sessionRef)} has been ${st} for ${stalledMin} min and needs a person`,
          "duty",
        );
        events.push({ lane: lane.key, action: "stuck" });
        continue;
      }
      if (lane.status === "waiting") continue;
      const idleMin = (now - lane.lastActivityAt) / 60_000;
      const due = NUDGE_MINUTES[lane.nudges];
      if (due === undefined || idleMin < due) continue;
      lane.nudges += 1;
      lane.log.push({ at: now, kind: "nudge", text: `idle ${Math.floor(idleMin)} min` });
      d.store.saveLane(lane);
      if (lane.nudges < NUDGE_MINUTES.length) {
        await sendOrThrow(
          d,
          lane.key,
          prompt("nudge.md", { key: lane.key, minutes: String(Math.floor(idleMin)), dori: d.doriCmd }),
          "duty",
        );
        events.push({ lane: lane.key, action: `nudge-${lane.nudges}` });
      } else {
        await tellLead(
          d,
          `[ESCALATE ${lane.key}] idle ${Math.floor(idleMin)} min with no READY after ${lane.nudges - 1} nudges`,
          "duty",
        );
        events.push({ lane: lane.key, action: "escalated" });
      }
    } catch (e) {
      // One lane's failed status read or delivery must not end the loop for the other lanes.
      events.push({ lane: listed.key, action: "lane-failed", detail: failureDetail(e) });
    }
  }
  const count = (pred: (a: string) => boolean) => events.filter((e) => pred(e.action)).length;
  d.usage.touch();
  d.usage.duty({
    ticks: 1,
    flushed: count((a) => a === "flushed"),
    nudges: count((a) => a.startsWith("nudge-")),
    escalations: count((a) => a === "escalated"),
    lost: count((a) => a === "lost"),
    stuck: count((a) => a === "stuck"),
  });
  return events;
}
