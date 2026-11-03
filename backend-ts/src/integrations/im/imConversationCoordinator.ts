/**
 * Provider-neutral human conversation orchestration. Adapters supply protocol
 * and provenance hooks; this coordinator owns policy gating, replay/in-flight
 * suppression, best-effort ack ordering, routing/target preparation and one
 * reply transition per Supervisor turn.
 *
 * Messages of one conversation share a lane. While a Supervisor turn is
 * running, a new message is first steered into that live turn; if the turn
 * cannot take it, the message waits and every waiting message is merged into
 * the next turn. One turn produces one reply to its newest message, and all
 * merged or steered messages are reported as handled by that reply.
 */
export type ImConversationResult = { reason: string; replied: boolean };

export const IM_MERGED_REASON = "merged_into_turn";

type CoordinatorHooks<TInput, TPrepared, TRun> = {
  acknowledge(input: TInput): Promise<void>;
  alreadyHandled(input: TInput): boolean;
  dedupeKey(input: TInput): string;
  /** Messages with the same key are serialized and merged; defaults to the dedupe key (no merging). */
  laneKey?(input: TInput, prepared: TPrepared): string;
  /** Quiet period before a lane starts its first turn so a quick burst becomes one turn. */
  mergeWindowMs?: number;
  policy(input: TInput): string;
  prepare(input: TInput): TPrepared;
  /** `merged` are older messages folded into this turn, oldest first; `input` is the newest. */
  reply(input: TInput, run: TRun, merged: TInput[]): Promise<ImConversationResult>;
  run(input: TInput, prepared: TPrepared, merged: TInput[]): Promise<TRun>;
  /** Try to inject the message into the live turn of its lane; true when the live turn accepted it. */
  steer?(input: TInput, prepared: TPrepared): Promise<boolean>;
  text(run: TRun): string;
};

type LaneItem<TInput, TPrepared> = {
  input: TInput;
  seq: number;
  prepared: TPrepared;
  reject(error: unknown): void;
  resolve(result: ImConversationResult): void;
};

type Lane<TInput, TPrepared> = {
  pending: LaneItem<TInput, TPrepared>[];
  running: boolean;
  steered: LaneItem<TInput, TPrepared>[];
  steering: Set<Promise<void>>;
};

export function createImConversationCoordinator<TInput, TPrepared, TRun>(hooks: CoordinatorHooks<TInput, TPrepared, TRun>) {
  const inFlight = new Set<string>();
  const lanes = new Map<string, Lane<TInput, TPrepared>>();
  let sequence = 0;

  async function drain(key: string, lane: Lane<TInput, TPrepared>): Promise<void> {
    try {
      if ((hooks.mergeWindowMs ?? 0) > 0) await delay(hooks.mergeWindowMs!);
      while (lane.pending.length > 0 || lane.steering.size > 0) {
        if (lane.pending.length === 0) {
          // A steer that the finished turn declined comes back as pending.
          await Promise.all([...lane.steering]);
          continue;
        }
        const batch = lane.pending.splice(0);
        lane.steered = [];
        const primary = batch[batch.length - 1]!;
        const older = batch.slice(0, -1);
        try {
          const run = await hooks.run(primary.input, primary.prepared, older.map((item) => item.input));
          // The live turn only accepts a steer it will still deliver, so wait
          // for undecided steers before deciding who this reply covers.
          await Promise.all([...lane.steering]);
          const folded = [...older, ...lane.steered];
          lane.steered = [];
          if (hooks.text(run).trim() === "") {
            settle(primary, folded, { reason: "empty_agent_reply", replied: false });
            continue;
          }
          const result = await hooks.reply(primary.input, run, folded.map((item) => item.input));
          settle(primary, folded, result);
        } catch (error) {
          await Promise.all([...lane.steering]);
          for (const item of [...batch, ...lane.steered]) item.reject(error);
          lane.steered = [];
        }
      }
    } finally {
      lane.running = false;
      if (lanes.get(key) === lane && lane.pending.length === 0) lanes.delete(key);
      else if (lane.pending.length > 0) start(key, lane);
    }
  }

  function start(key: string, lane: Lane<TInput, TPrepared>): void {
    lane.running = true;
    void drain(key, lane);
  }

  return {
    async handle(input: TInput): Promise<ImConversationResult> {
      const policy = hooks.policy(input);
      if (policy) return { reason: policy, replied: false };
      const key = hooks.dedupeKey(input);
      if (inFlight.has(key)) return { reason: "duplicate_reply_in_flight", replied: false };
      inFlight.add(key);
      try {
        if (hooks.alreadyHandled(input)) return { reason: "duplicate_reply", replied: false };
        // Provider adapters must make acknowledgement best-effort; completion
        // here only establishes ordering before the potentially slow PI turn.
        await hooks.acknowledge(input);
        const prepared = hooks.prepare(input);
        const laneKey = hooks.laneKey?.(input, prepared) || key;
        let lane = lanes.get(laneKey);
        if (!lane) {
          lane = { pending: [], running: false, steered: [], steering: new Set() };
          lanes.set(laneKey, lane);
        }
        const current = lane;
        return await new Promise<ImConversationResult>((resolve, reject) => {
          const item = { input, prepared, reject, resolve, seq: sequence += 1 };
          if (!current.running) {
            current.pending.push(item);
            start(laneKey, current);
            return;
          }
          if (current.pending.length > 0 || !hooks.steer) {
            enqueue(current, item);
            return;
          }
          const steering: Promise<void> = hooks.steer(input, prepared).then(
            (accepted) => accepted ? void current.steered.push(item) : enqueue(current, item),
            () => enqueue(current, item)
          ).finally(() => current.steering.delete(steering));
          current.steering.add(steering);
        });
      } finally {
        inFlight.delete(key);
      }
    }
  };
}

function enqueue<TInput, TPrepared>(lane: Lane<TInput, TPrepared>, item: LaneItem<TInput, TPrepared>): void {
  lane.pending.push(item);
  lane.pending.sort((left, right) => left.seq - right.seq);
}

function settle<TInput, TPrepared>(
  primary: LaneItem<TInput, TPrepared>,
  folded: LaneItem<TInput, TPrepared>[],
  result: ImConversationResult
): void {
  primary.resolve(result);
  for (const item of folded) item.resolve({ reason: IM_MERGED_REASON, replied: result.replied });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
