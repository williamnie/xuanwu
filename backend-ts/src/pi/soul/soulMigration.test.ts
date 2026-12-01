import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { migratePersonaToSoul, PI_SOUL_MIGRATION_ACTOR } from "../../db/schema/102_pi_soul.ts";
import { getPiSoul, listPiSoulHistory } from "../../db/repositories/pi/soul.ts";
import { chatLanguageMode } from "../../i18n/chatLanguageMode.ts";
import { useTempDirs } from "../../testing/harness.ts";
import { compileSoul, DEFAULT_SOUL } from "./soul.ts";
import { chatLanguageModeFromPersona, soulFromPersona, type LegacyPersonaFields } from "./soulFromPersona.ts";

const tempDir = useTempDirs("xuanwu-soul-migration-");

/** 迁移后“它是谁”小节的三行。 */
function identity(soul: string): Record<string, string> {
  return Object.fromEntries([...soul.matchAll(/^- (名字|性格|口吻)：(.*)$/gm)].map((match) => [match[1], match[2]]));
}

const DEFAULT_IDENTITY = identity(DEFAULT_SOUL());

describe("persona → Soul (TD-7 第 6 节)", () => {
  // 四个字段的全部组合：enabled × personality × communication_style × verbosity × language_mode。
  const combos: LegacyPersonaFields[] = [];
  for (const enabled of [0, 1])
    for (const personality of ["", "严谨\n- 不说废话"])
      for (const communication_style of ["", "先说结论。\n再说理由"])
        for (const verbosity of ["adaptive", "concise", "detailed"])
          for (const language_mode of ["system", "follow_user"])
            combos.push({ enabled, personality, communication_style, verbosity, language_mode });

  test.each(combos.map((persona) => [JSON.stringify(persona), persona] as const))("maps %s", (_label, persona) => {
    const soul = soulFromPersona(persona, "Xuanwu Supervisor");
    const fields = identity(soul);
    expect(fields.名字).toBe("玄武");
    // 除“它是谁”三行外，模板其余部分原样保留。
    expect(soul.replace(/^- (名字|性格|口吻)：.*$/gm, "")).toBe(DEFAULT_SOUL().replace(/^- (名字|性格|口吻)：.*$/gm, ""));
    // language_mode 从不进 Soul。
    expect(soul).not.toContain("follow_user");
    expect(soul).not.toContain("跟随");
    if (persona.enabled !== 1) {
      expect(soul).toBe(DEFAULT_SOUL());
      expect(chatLanguageModeFromPersona(persona)).toBe("system");
      return;
    }
    expect(fields.性格).toBe(persona.personality ? "严谨；不说废话" : DEFAULT_IDENTITY.性格);
    const tone = persona.communication_style ? "先说结论。再说理由" : DEFAULT_IDENTITY.口吻;
    const extra = { adaptive: "", concise: "回答简短", detailed: "回答详细，讲清必要的背景和理由" }[persona.verbosity]!;
    expect(fields.口吻).toBe(extra === "" ? tone : `${tone}${/[。；]$/.test(tone) ? "" : "；"}${extra}`);
    expect(chatLanguageModeFromPersona(persona)).toBe(persona.language_mode === "follow_user" ? "follow_user" : "system");
  });

  test("uses a customized supervisor name even when persona is disabled", () => {
    const disabled = { enabled: 0, personality: "x", communication_style: "y", verbosity: "concise", language_mode: "follow_user" };
    expect(identity(soulFromPersona(disabled, "石头")).名字).toBe("石头");
    expect(identity(soulFromPersona(null, "  ")).名字).toBe("玄武");
    expect(chatLanguageModeFromPersona(null)).toBe("system");
  });

  test("migrated Soul compiles into the chat prompt without placeholders", () => {
    const soul = soulFromPersona({
      enabled: 1, personality: "严谨", communication_style: "", verbosity: "concise", language_mode: "system"
    }, "阿青");
    expect(compileSoul(soul)).toBe("# Soul\n\n## 它是谁\n- 名字：阿青\n- 性格：严谨\n- 口吻：短句；拿不准就直说拿不准；回答简短");
  });
});

describe("102_pi_soul migration", () => {
  /** 老版本数据库里一定有默认 supervisor 的 persona 行（063 当时补的）；新代码不再创建，这里显式构造。 */
  function legacyPersonaRow(db: RunnerDatabase): void {
    db.sqlite.run("insert or ignore into pi_persona (supervisor_id) values ('runner-default')");
  }

  async function upgradedDatabase(setup: (db: RunnerDatabase) => void): Promise<RunnerDatabase> {
    const stateDir = join(await tempDir(), "state");
    const before = await openDatabase({ stateDir });
    legacyPersonaRow(before);
    setup(before);
    // 模拟 102 之前的数据库：撤掉 Soul 表与迁移记录，重新打开时迁移再跑一次。
    before.sqlite.run("drop table pi_soul");
    before.sqlite.run("drop table pi_soul_history");
    before.sqlite.run("delete from schema_migrations where id='102_pi_soul'");
    before.sqlite.run("delete from app_preferences where key='chat.language_mode'");
    before.close();
    return openDatabase({ stateDir });
  }

  test("migrates an enabled follow_user persona into Soul, history, and chat.language_mode", async () => {
    const db = await upgradedDatabase((raw) => {
      raw.sqlite.run("update pi_agents set name='石头' where id='runner-default'");
      raw.sqlite.run(`update pi_persona set enabled=1, personality='严谨', communication_style='先说结论',
        verbosity='concise', language_mode='follow_user', revision=3 where supervisor_id='runner-default'`);
    });
    try {
      const soul = getPiSoul(db);
      expect(soul).toMatchObject({ revision: 1, updated_by: PI_SOUL_MIGRATION_ACTOR, is_default: false });
      expect(identity(soul.content)).toEqual({ 名字: "石头", 性格: "严谨", 口吻: "先说结论；回答简短" });
      expect(listPiSoulHistory(db)).toEqual([expect.objectContaining({ revision: 1, content: soul.content })]);
      expect(chatLanguageMode(db)).toBe("follow_user");
      // persona 表保留（兼容窗与回滚）。
      expect(db.sqlite.query("select revision from pi_persona").get()).toEqual({ revision: 3 });
    } finally {
      db.close();
    }
  });

  test("a disabled persona yields the default template and system language mode", async () => {
    const db = await upgradedDatabase((raw) => {
      raw.sqlite.run(`update pi_persona set enabled=0, personality='不该进来', verbosity='detailed',
        language_mode='follow_user' where supervisor_id='runner-default'`);
    });
    try {
      expect(getPiSoul(db).content).toBe(DEFAULT_SOUL());
      expect(chatLanguageMode(db)).toBe("system");
    } finally {
      db.close();
    }
  });

  test("runs only while pi_soul is empty and never overwrites an existing setting", async () => {
    const db = await openDatabase({ stateDir: join(await tempDir(), "state") });
    try {
      legacyPersonaRow(db);
      db.sqlite.run("update pi_persona set enabled=1, language_mode='follow_user' where supervisor_id='runner-default'");
      db.sqlite.run("insert into app_preferences (key, value, updated_at) values ('chat.language_mode', 'system', 'x')");
      expect(migratePersonaToSoul(db.sqlite)).toBe(true);
      expect(chatLanguageMode(db)).toBe("system");
      const first = getPiSoul(db);
      db.sqlite.run("update pi_persona set personality='第二次不该生效' where supervisor_id='runner-default'");
      expect(migratePersonaToSoul(db.sqlite)).toBe(false);
      expect(getPiSoul(db)).toEqual(first);
    } finally {
      db.close();
    }
  });

  test("a fresh install has no persona row, no Soul row, and reads the default template", async () => {
    const db = await openDatabase({ stateDir: join(await tempDir(), "state") });
    try {
      expect(db.sqlite.query("select count(*) as n from pi_persona").get()).toEqual({ n: 0 });
      expect(getPiSoul(db)).toMatchObject({ content: DEFAULT_SOUL(), revision: 0, is_default: true });
      expect(chatLanguageMode(db)).toBe("system");
    } finally {
      db.close();
    }
  });
});
