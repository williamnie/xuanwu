import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { ReleaseProfile } from "../delivery/effectTypes.ts";
import { Projects } from "./book.ts";
import { checkedReleaseProfile } from "./releaseProfile.ts";

/** 仅供考题搭出升级前的项目库，复现已有授权和交付。 */
export class LegacyProjects extends Projects {
  private readonly legacy: Database;
  private readonly now: () => number;

  constructor(dir: string, options: ConstructorParameters<typeof Projects>[1]) {
    super(dir, options);
    this.now = () => options.now();
    this.legacy = new Database(join(dir, "projects.db"));
    this.legacy.run(`create table if not exists release_profiles (
      project_id integer not null, ref text not null, target_key text not null, environment text not null,
      revision integer not null, spec text not null, confirmed_by text not null, confirmed_at integer not null,
      risk_at integer, risk_by text, primary key (project_id, ref, target_key, environment)
    )`);
  }

  setReleaseProfile(id: number, input: unknown, confirmedBy: string): ReleaseProfile {
    const project = this.get(id), spec = checkedReleaseProfile(input);
    const row = this.legacy.query(`insert into release_profiles (project_id,ref,target_key,environment,revision,spec,confirmed_by,confirmed_at)
      values (?,?,?,?,1,?,?,?) on conflict(project_id,ref,target_key,environment) do update
      set revision=revision+1,spec=excluded.spec,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,risk_at=null,risk_by=null
      returning revision`).get(project.id, spec.ref, spec.targetKey, spec.environment ?? "", JSON.stringify(spec), confirmedBy, this.now()) as { revision: number };
    return { ...spec, projectId: project.id, revision: row.revision, riskAcknowledged: false };
  }

  acknowledgeReleaseRisk(profile: Pick<ReleaseProfile, "projectId" | "ref" | "targetKey" | "environment" | "revision">, device: string): boolean {
    return this.legacy.run("update release_profiles set risk_at=?,risk_by=? where project_id=? and ref=? and target_key=? and environment=? and revision=?",
      [this.now(), device, profile.projectId, profile.ref, profile.targetKey, profile.environment ?? "", profile.revision]).changes === 1;
  }

  override close(): void {
    this.legacy.close();
    super.close();
  }
}
