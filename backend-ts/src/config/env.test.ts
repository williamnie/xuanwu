import { expect, test, describe } from "bun:test";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENV_KEYS, buildConfig, loadConfig } from "./env.ts";
import { tempStateDir } from "./envTestFixtures.ts";
import { redactSensitiveText } from "../util/redact.ts";

describe("Bun backend config", () => {
  test("uses Bun live defaults", () => {
    expect(buildConfig()).toEqual({
      addr: "127.0.0.1:3008",
      agenticAddr: "127.0.0.1:3010",
      stateDir: "data-bun",
      dbPath: "data-bun/runner.db",
      authToken: "",
      authTokenFile: "data-bun/auth_token",
      codexServer: {
        appCommand: expect.any(String),
        appEnv: {},
        cliCommand: "codex app-server --listen stdio://",
        mode: "cli"
      },
      codexSessionsDir: `${Bun.env.HOME}/.codex/sessions`,
      webDir: "",
      cliConnectors: { manifestDirs: [] },
      providers: {
        codex: { command: "codex app-server --listen stdio://", cwd: "", enabled: true, env: {}, timeoutMs: 1_800_000 },
        claude: {
          apiBaseUrl: "",
          apiPath: "",
          authMode: "local-cli",
          command: "claude",
          cwd: "",
          enabled: true,
          env: {},
          mode: "sdk",
          model: "",
          platformConfigDir: "",
          platformProfile: "",
          timeoutMs: 1_800_000
        },
        "pi-coding-agent": { command: "pi", cwd: "", enabled: true, env: {}, timeoutMs: 1_800_000 },
        qoder: {
          authMode: "local-cli",
          command: "qodercli",
          configDir: "",
          credential: "",
          credentialRef: "",
          cwd: "",
          enabled: true,
          env: {},
          mode: "sdk",
          model: "",
          timeoutMs: 1_800_000
        },
        antigravity: { authMode: "local-cli", command: "agy", configDir: "", cwd: "", enabled: true, env: {}, mode: "acp", model: "", timeoutMs: 1_800_000 }
      },
      runner: { maxParallelProjects: 1 },
      integrations: {
        feishu: {
          allowedChatIds: [],
          allowedUserIds: [],
          appId: "",
          appSecret: "",
          defaultChatId: "",
          defaultUserId: "",
          encryptKey: "",
          projectMappings: [],
          receiveMode: "websocket",
          verificationToken: ""
        },
        telegram: {
          allowedChatIds: [], allowedUserIds: [], botToken: "", botTokenRef: "", defaultChatId: "",
          enabled: false, getMeCacheTtlSeconds: 300, pollTimeoutSeconds: 25, projectMappings: [], receiveMode: "long_polling"
        },
        github: {
          api_base_url: "https://api.github.com",
          display_name: "GitHub",
          git_base_url: "https://github.com",
          issueSync: expect.objectContaining({ enabled: false, repositories: [] }),
          graphql_base_url: "https://api.github.com/graphql",
          provider_id: "github",
          token: "",
          token_ref: "env://GITHUB_TOKEN",
          web_base_url: "https://github.com"
        },
        gitlab: {
          api_base_url: "https://gitlab.com/api/v4",
          display_name: "GitLab",
          git_base_url: "https://gitlab.com",
          provider_id: "gitlab",
          token: "",
          token_ref: "env://GITLAB_TOKEN",
          web_base_url: "https://gitlab.com"
        }
      }
    });
  });

  test("expands bare Codex command path to app-server stdio command", () => {
    expect(buildConfig({ codexCommand: "/opt/bin/codex" }).providers.codex).toMatchObject({
      command: "/opt/bin/codex app-server --listen stdio://"
    });
  });

  test("keeps explicit Codex app-server command unchanged", () => {
    expect(buildConfig({ codexCommand: "/opt/bin/codex --profile runner app-server --listen stdio://" }).providers.codex).toMatchObject({
      command: "/opt/bin/codex --profile runner app-server --listen stdio://"
    });
  });

  test("derives db and auth token paths from overridden state dir", () => {
    expect(buildConfig({ stateDir: "/tmp/codex-bun" })).toMatchObject({
      addr: "127.0.0.1:3008",
      stateDir: "/tmp/codex-bun",
      dbPath: "/tmp/codex-bun/runner.db",
      authToken: "",
      authTokenFile: "/tmp/codex-bun/auth_token",
      webDir: ""
    });
  });

  test("loads connector config from local settings before falling back to env", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "runner-settings.local.json"), JSON.stringify({
      integrations: {
        feishu: {
          allowedChatIds: ["oc_local"],
          allowedUserIds: ["ou_local"],
          appId: "cli_local",
          appSecret: "local-secret",
          defaultChatId: "oc_default_local",
          defaultUserId: "ou_default_local",
          encryptKey: "local-encrypt",
          projectMappings: "chat:oc_local=local-project",
          receiveMode: "websocket",
          verificationToken: "local-token"
        },
        github: {
          apiBaseUrl: "https://github.local/api/v3",
          graphqlBaseUrl: "https://github.local/api/graphql",
          token: "github-local-secret",
          tokenRef: "local://github/handoff",
          webBaseUrl: "https://github.local"
        },
        gitlab: {
          apiBaseUrl: "https://gitlab.local/api/v4",
          token: "gitlab-local-secret",
          tokenRef: "local://gitlab/handoff",
          webBaseUrl: "https://gitlab.local"
        }
      }
    }), "utf8");

    const config = loadConfig([], {
      [ENV_KEYS.stateDir]: stateDir,
      [ENV_KEYS.feishuAppId]: "cli_env",
      [ENV_KEYS.feishuAppSecret]: "env-secret",
      [ENV_KEYS.feishuVerificationToken]: "env-token",
      [ENV_KEYS.githubToken]: "github-env-secret",
      [ENV_KEYS.gitlabToken]: "gitlab-env-secret"
    });

    expect(config.integrations.feishu).toMatchObject({
      allowedChatIds: ["oc_local"],
      allowedUserIds: ["ou_local"],
      appId: "cli_local",
      appSecret: "local-secret",
      defaultChatId: "oc_default_local",
      defaultUserId: "ou_default_local",
      encryptKey: "local-encrypt",
      projectMappings: [{ chatId: "oc_local", projectId: "local-project" }],
      receiveMode: "websocket",
      verificationToken: "local-token"
    });
    expect(config.integrations.github).toMatchObject({
      api_base_url: "https://github.local/api/v3",
      git_base_url: "https://github.local",
      graphql_base_url: "https://github.local/api/graphql",
      token: "github-local-secret",
      token_ref: "local://github/handoff",
      web_base_url: "https://github.local"
    });
    expect(config.integrations.gitlab).toMatchObject({
      api_base_url: "https://gitlab.local/api/v4",
      git_base_url: "https://gitlab.local",
      token: "gitlab-local-secret",
      token_ref: "local://gitlab/handoff",
      web_base_url: "https://gitlab.local"
    });
  });
  test("loads Codex server selection from local settings", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "runner-settings.local.json"), JSON.stringify({
      providers: {
        codex: {
          appCommand: "/Applications/Codex.app/Contents/Resources/codex",
          cliCommand: "local-codex",
          serverMode: "app"
        }
      }
    }), "utf8");

    const config = loadConfig([], {
      [ENV_KEYS.stateDir]: stateDir,
      [ENV_KEYS.codexCommand]: "env-codex"
    });

    expect(config.codexServer).toMatchObject({
      appCommand: "/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      cliCommand: "local-codex app-server --listen stdio://",
      mode: "app"
    });
    expect(config.providers.codex).toMatchObject({
      command: "/Applications/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      env: expect.objectContaining({ BROWSER_USE_AVAILABLE_BACKENDS: "chrome,iab" })
    });
  });

  test("loads persisted Code Agent enablement for Codex, Claude and Pi", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "runner-settings.local.json"), JSON.stringify({
      providers: {
        codex: { enabled: false },
        claude: { enabled: false },
        "pi-coding-agent": { enabled: false }
      }
    }), "utf8");

    const config = loadConfig([], { [ENV_KEYS.stateDir]: stateDir });
    expect(config.providers.codex?.enabled).toBe(false);
    expect(config.providers.claude?.enabled).toBe(false);
    expect(config.providers["pi-coding-agent"]?.enabled).toBe(false);
  });

  test("loads Pi runtime settings from local settings", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "runner-settings.local.json"), JSON.stringify({
      providers: {
        pi: {
          command: "local-pi --offline",
          cwd: "/tmp/local-pi-project",
          enabled: false,
          timeoutMs: 9876
        }
      }
    }), "utf8");

    const config = loadConfig([], { [ENV_KEYS.stateDir]: stateDir });

    expect(config.providers["pi-coding-agent"]).toEqual({
      command: "local-pi --offline",
      cwd: "/tmp/local-pi-project",
      enabled: false,
      env: {},
      timeoutMs: 9876
    });
  });

  test("loads Qoder local settings over CLI flags and environment without persisting credentials", async () => {
    const stateDir = await tempStateDir();
    await writeFile(join(stateDir, "runner-settings.local.json"), JSON.stringify({
      providers: {
        qoder: {
          authMode: "service-account-secret-ref",
          command: "/local/xuanwu.qodercli",
          configDir: "/local/qoder-config",
          credentialRef: "env://QODER_TEST_SERVICE_ACCOUNT",
          enabled: false,
          model: "local-model",
          timeoutMs: 9876
        }
      }
    }), "utf8");

    const config = loadConfig([
      "--qoder-auth-mode", "pat-secret-ref",
      "--qoder-cmd", "/flag/xuanwu.qodercli",
      "--qoder-config-dir", "/flag/qoder-config",
      "--qoder-credential-ref", "env://QODER_FLAG_PAT",
      "--qoder-enabled", "true",
      "--qoder-model", "flag-model",
      "--qoder-timeout-ms", "8765"
    ], {
      [ENV_KEYS.stateDir]: stateDir,
      [ENV_KEYS.qoderCommand]: "/env/xuanwu.qodercli",
      [ENV_KEYS.qoderAuthMode]: "pat-env",
      QODER_PERSONAL_ACCESS_TOKEN: "env-pat-secret",
      QODER_TEST_SERVICE_ACCOUNT: "local-service-account-secret",
      QODER_FLAG_PAT: "flag-pat-secret"
    });

    expect(config.providers.qoder).toEqual({
      authMode: "service-account-secret-ref",
      command: "/local/xuanwu.qodercli",
      configDir: "/local/qoder-config",
      credential: "local-service-account-secret",
      credentialRef: "env://QODER_TEST_SERVICE_ACCOUNT",
      cwd: "",
      enabled: false,
      env: {},
      mode: "sdk",
      model: "local-model",
      timeoutMs: 9876
    });
    const persisted = await readFile(join(stateDir, "runner-settings.local.json"), "utf8");
    expect(persisted).not.toContain("local-service-account-secret");
    expect(redactSensitiveText("local-service-account-secret env-pat-secret")).toBe("[redacted] [redacted]");
  });

  test("lets Qoder CLI flags override environment and keeps PAT out of argv", () => {
    const config = loadConfig([
      "--qoder-auth-mode", "pat-env",
      "--qoder-cmd", "/flag/xuanwu.qodercli",
      "--qoder-config-dir", "/flag/qoder-config",
      "--qoder-model", "flag-model",
      "--qoder-timeout-ms", "7654"
    ], {
      [ENV_KEYS.qoderCommand]: "/env/xuanwu.qodercli",
      [ENV_KEYS.qoderConfigDir]: "/env/qoder-config",
      [ENV_KEYS.qoderModel]: "env-model",
      [ENV_KEYS.qoderTimeoutMs]: "6543",
      QODER_PERSONAL_ACCESS_TOKEN: "qoder-pat-secret"
    });

    expect(config.providers.qoder).toMatchObject({
      authMode: "pat-env",
      command: "/flag/xuanwu.qodercli",
      configDir: "/flag/qoder-config",
      env: { QODER_PERSONAL_ACCESS_TOKEN: "qoder-pat-secret" },
      model: "flag-model",
      timeoutMs: 7654
    });
    expect(() => loadConfig(["--qoder-pat", "must-not-appear-in-process-args"], {})).toThrow("Unknown config argument");
  });

  test("selects Codex App server mode from environment", () => {
    const config = loadConfig([], {
      [ENV_KEYS.codexServerMode]: "app",
      [ENV_KEYS.codexAppCommand]: "/opt/Codex.app/Contents/Resources/codex",
      [ENV_KEYS.codexEnv]: "SAFE_VALUE=ok"
    });

    expect(config.codexServer).toMatchObject({
      appCommand: "/opt/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      mode: "app"
    });
    expect(config.providers.codex).toMatchObject({
      command: "/opt/Codex.app/Contents/Resources/codex app-server --listen stdio://",
      env: expect.objectContaining({
        BROWSER_USE_AVAILABLE_BACKENDS: "chrome,iab",
        SAFE_VALUE: "ok"
      })
    });
  });
});
