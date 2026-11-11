/**
 * 运行时的分拣模型：转发到统一入口 `createBrainModel(db, "inbox_triage")`（pi/brain/brainModel.ts）。
 * 分拣模型经 `pi.model_policy` 的 triage 档取（未设置时回落到对话模型）；调用方可传 `pick` 覆盖。
 *
 * 只给收件箱分拣用。其他用途直接调 `createBrainModel` 并写自己的用途，不要借用这个函数。
 * 测试与回放不走这里，直接向 triageRunner 注入假模型。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { brainModelConfigured, createBrainModel, type BrainModelOptions } from "../brain/brainModel.ts";
import type { TriageModel } from "./triageRunner.ts";

export type PiTriageModelOptions = BrainModelOptions;

export function piTriageModelConfigured(db: RunnerDatabase, options: PiTriageModelOptions = {}): boolean {
  return brainModelConfigured(db, "inbox_triage", options);
}

export function createPiTriageModel(db: RunnerDatabase, options: PiTriageModelOptions = {}): TriageModel {
  return createBrainModel(db, "inbox_triage", options);
}
