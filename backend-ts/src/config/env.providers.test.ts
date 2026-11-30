import { expect, test, describe } from "bun:test";
import { ENV_KEYS, loadConfig, buildConfig } from "./env.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempStateDir } from "./envTestFixtures.ts";

describe("Bun backend config", () => {
  test("reads runtime environment overrides including provider settings", () => {
    const config = loadConfig([], {
      [ENV_KEYS.addr]: "127.0.0.1:3999",
      [ENV_KEYS.stateDir]: "/tmp/state-bun",
      [ENV_KEYS.dbPath]: "/tmp/runner-bun.db",
      [ENV_KEYS.authToken]: "env-token",
      [ENV_KEYS.authTokenFile]: "/tmp/token-bun",
      [ENV_KEYS.codexSessionsDir]: "/tmp/codex-sessions",
      [ENV_KEYS.webDir]: "/tmp/frontend-dist",
      [ENV_KEYS.agenticAddr]: "127.0.0.1:4010",
      [ENV_KEYS.codexCommand]: "/opt/bin/codex app-server --listen stdio://",
      [ENV_KEYS.codexCwd]: "/tmp/project",
      [ENV_KEYS.codexEnv]: "CODEX_HOME=/tmp/codex, SAFE_VALUE=ok, CODEX_API_KEY=secret",
      [ENV_KEYS.codexTimeoutMs]: "1234",
      [ENV_KEYS.runnerMaxParallelProjects]: "3",
      [ENV_KEYS.cliConnectorDirs]: "/tmp/connectors-a,/tmp/connectors-b",
      [ENV_KEYS.claudeCommand]: "/opt/bin/claude",
      [ENV_KEYS.claudeCwd]: "/tmp/claude-project",
      [ENV_KEYS.claudeEnv]: "ANTHROPIC_API_KEY=anthropic-secret,SAFE_CLAUDE=ok",
      [ENV_KEYS.claudeModel]: "claude-sonnet-4-5",
      [ENV_KEYS.claudeTimeoutMs]: "2345",
      [ENV_KEYS.piCommand]: "/opt/bin/pi --offline",
      [ENV_KEYS.piCwd]: "/tmp/pi-project",
      [ENV_KEYS.piEnabled]: "false",
      [ENV_KEYS.piEnv]: "SAFE_PI=ok",
      [ENV_KEYS.piTimeoutMs]: "3456",
      [ENV_KEYS.feishuAllowedChatIds]: "oc_a,oc_b",
      [ENV_KEYS.feishuAllowedUserIds]: "ou_1",
      [ENV_KEYS.feishuAppId]: "cli_app_id",
      [ENV_KEYS.feishuAppSecret]: "app-secret-value",
      [ENV_KEYS.feishuDefaultChatId]: "oc_default",
      [ENV_KEYS.feishuDefaultUserId]: "ou_default",
      [ENV_KEYS.feishuEncryptKey]: "encrypt-secret-value",
      [ENV_KEYS.feishuProjectMappings]: "chat:oc_a=xuanwu",
      [ENV_KEYS.feishuReceiveMode]: "callback",
      [ENV_KEYS.feishuVerificationToken]: "verify-secret-value",
      [ENV_KEYS.githubApiUrl]: "https://github.example/api/v3",
      [ENV_KEYS.githubGraphqlUrl]: "https://github.example/api/graphql",
      [ENV_KEYS.githubServerUrl]: "https://github.example",
      [ENV_KEYS.githubToken]: "github-secret-value",
      [ENV_KEYS.githubTokenRef]: "env://GITHUB_HANDOFF_TOKEN",
      [ENV_KEYS.gitlabApiUrl]: "https://gitlab.example/api/v4",
      [ENV_KEYS.gitlabServerUrl]: "https://gitlab.example",
      [ENV_KEYS.gitlabToken]: "gitlab-secret-value",
      [ENV_KEYS.gitlabTokenRef]: "env://GITLAB_HANDOFF_TOKEN"
    });
    expect(redactSensitiveText("upstream echoed anthropic-secret")).toBe("upstream echoed [redacted]");

    expect(config).toEqual({
      addr: "127.0.0.1:3999",
      agenticAddr: "127.0.0.1:4010",
      stateDir: "/tmp/state-bun",
      dbPath: "/tmp/runner-bun.db",
      authToken: "env-token",
      authTokenFile: "/tmp/token-bun",
      codexServer: {
        appCommand: expect.any(String),
        appEnv: {},
        cliCommand: "/opt/bin/codex app-server --listen stdio://",
        mode: "cli"
      },
      codexSessionsDir: "/tmp/codex-sessions",
      webDir: "/tmp/frontend-dist",
      cliConnectors: { manifestDirs: ["/tmp/connectors-a", "/tmp/connectors-b"] },
      providers: {
        codex: {
          command: "/opt/bin/codex app-server --listen stdio://",
          cwd: "/tmp/project",
          enabled: true,
          env: { CODEX_HOME: "/tmp/codex", SAFE_VALUE: "ok", CODEX_API_KEY: "secret" },
          timeoutMs: 1234
        },
        claude: {
          apiBaseUrl: "",
          apiPath: "",
          authMode: "environment",
          command: "/opt/bin/claude",
          cwd: "/tmp/claude-project",
          enabled: true,
          env: { ANTHROPIC_API_KEY: "anthropic-secret", SAFE_CLAUDE: "ok" },
          mode: "sdk",
          model: "claude-sonnet-4-5",
          platformConfigDir: "",
          platformProfile: "",
          timeoutMs: 2345
        },
        "pi-coding-agent": {
          command: "/opt/bin/pi --offline",
          cwd: "/tmp/pi-project",
          enabled: false,
          env: { SAFE_PI: "ok" },
          timeoutMs: 3456
        },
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
      runner: { maxParallelProjects: 3 },
      integrations: {
        feishu: {
          allowedChatIds: ["oc_a", "oc_b"],
          allowedUserIds: ["ou_1"],
          appId: "cli_app_id",
          appSecret: "app-secret-value",
          defaultChatId: "oc_default",
          defaultUserId: "ou_default",
          encryptKey: "encrypt-secret-value",
          projectMappings: [{ chatId: "oc_a", projectId: "xuanwu" }],
          receiveMode: "callback",
          verificationToken: "verify-secret-value"
        },
        telegram: {
          allowedChatIds: [], allowedUserIds: [], botToken: "", botTokenRef: "", defaultChatId: "",
          enabled: false, getMeCacheTtlSeconds: 300, pollTimeoutSeconds: 25, projectMappings: [], receiveMode: "long_polling"
        },
        github: {
          api_base_url: "https://github.example/api/v3",
          display_name: "GitHub",
          git_base_url: "https://github.example",
          issueSync: expect.objectContaining({ enabled: false, repositories: [] }),
          graphql_base_url: "https://github.example/api/graphql",
          provider_id: "github",
          token: "github-secret-value",
          token_ref: "env://GITHUB_HANDOFF_TOKEN",
          web_base_url: "https://github.example"
        },
        gitlab: {
          api_base_url: "https://gitlab.example/api/v4",
          display_name: "GitLab",
          git_base_url: "https://gitlab.example",
          provider_id: "gitlab",
          token: "gitlab-secret-value",
          token_ref: "env://GITLAB_HANDOFF_TOKEN",
          web_base_url: "https://gitlab.example"
        }
      }
    });
  });
  test("lets CLI flags override environment", () => {
    const env = { [ENV_KEYS.addr]: "127.0.0.1:3999", [ENV_KEYS.authToken]: "env-token" };
    const config = loadConfig([
      "serve",
      "--addr", "127.0.0.1:4018",
      "--agentic-addr", "127.0.0.1:4019",
      "--state-dir=/tmp/cli-state",
      "--db", "/tmp/cli.db",
      "--auth-token", "cli-token",
      "--auth-token-file", "/tmp/cli-token",
      "--codex-sessions-dir", "/tmp/cli-sessions",
      "--web-dir", "/tmp/cli-web",
      "--codex-cmd", "cli-codex app-server --listen stdio://",
      "--codex-cwd=/tmp/cli-project",
      "--codex-env", "CODEX_HOME=/tmp/cli-codex",
      "--codex-timeout-ms", "5678",
      "--max-parallel-projects", "4",
      "--cli-connector-dirs", "/tmp/cli-connectors",
      "--claude-cmd", "cli-claude",
      "--claude-cwd=/tmp/cli-claude-project",
      "--claude-env", "ANTHROPIC_API_KEY=cli-secret",
      "--claude-model", "claude-opus",
      "--claude-timeout-ms", "6789",
      "--pi-cmd", "cli-pi --offline",
      "--pi-cwd=/tmp/cli-pi-project",
      "--pi-enabled", "false",
      "--pi-env", "SAFE_PI=cli-ok",
      "--pi-timeout-ms", "7890"
    ], env);

    expect(config).toEqual({
      addr: "127.0.0.1:4018",
      agenticAddr: "127.0.0.1:4019",
      stateDir: "/tmp/cli-state",
      dbPath: "/tmp/cli.db",
      authToken: "cli-token",
      authTokenFile: "/tmp/cli-token",
      codexServer: {
        appCommand: expect.any(String),
        appEnv: {},
        cliCommand: "cli-codex app-server --listen stdio://",
        mode: "cli"
      },
      codexSessionsDir: "/tmp/cli-sessions",
      webDir: "/tmp/cli-web",
      cliConnectors: { manifestDirs: ["/tmp/cli-connectors"] },
      providers: {
        codex: {
          command: "cli-codex app-server --listen stdio://",
          cwd: "/tmp/cli-project",
          enabled: true,
          env: { CODEX_HOME: "/tmp/cli-codex" },
          timeoutMs: 5678
        },
        claude: {
          apiBaseUrl: "",
          apiPath: "",
          authMode: "environment",
          command: "cli-claude",
          cwd: "/tmp/cli-claude-project",
          enabled: true,
          env: { ANTHROPIC_API_KEY: "cli-secret" },
          mode: "sdk",
          model: "claude-opus",
          platformConfigDir: "",
          platformProfile: "",
          timeoutMs: 6789
        },
        "pi-coding-agent": {
          command: "cli-pi --offline",
          cwd: "/tmp/cli-pi-project",
          enabled: false,
          env: { SAFE_PI: "cli-ok" },
          timeoutMs: 7890
        },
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
      runner: { maxParallelProjects: 4 },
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

  test("maps Runner Claude SDK base/path/key settings without exposing a key CLI flag", () => {
    const config = loadConfig([
      "--claude-mode", "sdk",
      "--claude-api-base-url", "https://gateway.example/v1/",
      "--claude-api-path", "/anthropic/",
      "--claude-model", "claude-sonnet"
    ], {
      [ENV_KEYS.claudeApiKey]: "sdk-secret",
      [ENV_KEYS.claudeEnv]: "SAFE_CLAUDE=ok"
    });

    expect(config.providers.claude).toMatchObject({
      apiBaseUrl: "https://gateway.example/v1/anthropic",
      apiPath: "/anthropic",
      env: {
        ANTHROPIC_API_KEY: "sdk-secret",
        ANTHROPIC_BASE_URL: "https://gateway.example/v1/anthropic",
        SAFE_CLAUDE: "ok"
      },
      mode: "sdk",
      model: "claude-sonnet"
    });
    expect(() => loadConfig(["--claude-api-key", "must-not-appear-in-process-args"], {})).toThrow("Unknown config argument");
  });

  test("loads a persisted Claude API key file without exposing it in process arguments", async () => {
    const stateDir = await tempStateDir();
    const keyFile = join(stateDir, "claude_api_key");
    await writeFile(keyFile, "sdk-file-secret\n", { mode: 0o600 });

    const config = loadConfig([], {
      [ENV_KEYS.claudeApiKeyFile]: keyFile,
      [ENV_KEYS.claudeApiBaseUrl]: "https://gateway.example"
    });

    expect(config.providers.claude?.env).toEqual({
      ANTHROPIC_API_KEY: "sdk-file-secret",
      ANTHROPIC_BASE_URL: "https://gateway.example"
    });
    expect(config.providers.claude).not.toHaveProperty("apiKeyFile");
  });

  test("preserves the SDK standard auth token variables in the isolated Claude environment", () => {
    const config = loadConfig([], {
      ANTHROPIC_AUTH_TOKEN: "anthropic-auth-token",
      CLAUDE_CODE_OAUTH_TOKEN: "claude-oauth-token"
    });

    expect(config.providers.claude?.env).toEqual({
      ANTHROPIC_AUTH_TOKEN: "anthropic-auth-token",
      CLAUDE_CODE_OAUTH_TOKEN: "claude-oauth-token"
    });
    expect(redactSensitiveText("anthropic-auth-token claude-oauth-token")).toBe("[redacted] [redacted]");
  });
  test("maps an Anthropic platform OAuth profile without allowing environment credentials to override it", () => {
    const config = loadConfig([], {
      [ENV_KEYS.claudeAuthMode]: "platform-profile",
      [ENV_KEYS.claudePlatformConfigDir]: "/tmp/anthropic-profile",
      [ENV_KEYS.claudePlatformProfile]: "runner",
      [ENV_KEYS.claudeApiKey]: "must-not-win",
      ANTHROPIC_AUTH_TOKEN: "must-not-win-either"
    });

    expect(config.providers.claude).toMatchObject({
      authMode: "platform-profile",
      env: {
        ANTHROPIC_CONFIG_DIR: "/tmp/anthropic-profile",
        ANTHROPIC_PROFILE: "runner"
      },
      mode: "sdk",
      platformConfigDir: "/tmp/anthropic-profile",
      platformProfile: "runner"
    });
    expect(config.providers.claude?.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(config.providers.claude?.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
  });

  test("defaults SDK and explicit CLI fallback to local login and rejects incompatible profile auth", () => {
    expect(buildConfig().providers.claude).toMatchObject({
      authMode: "local-cli",
      mode: "sdk"
    });
    expect(buildConfig({ claudeMode: "cli-fallback" }).providers.claude).toMatchObject({
      authMode: "local-cli",
      mode: "cli-fallback"
    });
    expect(buildConfig({ claudeMode: "cli-fallback", claudeEnv: "ANTHROPIC_API_KEY=key" }).providers.claude).toMatchObject({
      authMode: "environment",
      mode: "cli-fallback"
    });
    expect(buildConfig({ claudeMode: "sdk", claudeAuthMode: "local-cli" }).providers.claude).toMatchObject({
      authMode: "local-cli",
      mode: "sdk"
    });
    expect(() => buildConfig({ claudeMode: "cli-fallback", claudeAuthMode: "platform-profile" })).toThrow("requires XUANWU_CLAUDE_MODE=sdk");
    expect(() => buildConfig({ claudeAuthMode: "platform-profile", claudePlatformProfile: "../unsafe" })).toThrow("PLATFORM_PROFILE");
  });

  test("keeps Claude CLI as an explicit fallback and rejects unsafe API bases", () => {
    expect(buildConfig({ claudeMode: "cli-fallback" }).providers.claude?.mode).toBe("cli-fallback");
    expect(buildConfig({ claudeApiBaseUrl: "https://gateway.example" }).providers.claude).toMatchObject({
      authMode: "local-cli",
      mode: "sdk"
    });
    expect(() => buildConfig({ claudeApiBaseUrl: "file:///tmp/proxy" })).toThrow("must be an http(s) URL");
  });
});
