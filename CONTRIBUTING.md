# Contributing to Xuanwu

Thank you for helping improve Xuanwu. Bug reports, design feedback, documentation fixes, and
focused code contributions are welcome.

## Before you start

1. Search existing issues and discussions before opening a new one.
2. For a bug, include the Xuanwu version, operating system, provider, reproduction steps,
   expected behavior, and redacted logs or screenshots.
3. Open an issue before a large feature, public contract change, database migration, or broad
   refactor.
4. Do not report security vulnerabilities in a public issue; follow [SECURITY.md](SECURITY.md).

Never include API keys, bearer tokens, cookies, private repository contents, personal paths,
or unredacted provider errors in an issue or pull request.

## Development setup

Install Bun, Node.js/npm, Git, and an authenticated Codex CLI, then run:

```bash
git clone https://github.com/williamnie/xuanwu.git
cd xuanwu
./dev.sh
```

The backend lives in `backend-ts/`, the React frontend in `frontend/`, and current product
contracts under `docs/architecture/xuanwu/`. Start architecture work from the
[canonical index](docs/architecture/README.md); top-level dated design documents are historical
records unless that index says otherwise.

## Change guidelines

- Keep changes focused and preserve compatibility unless the proposal explicitly includes a
  migration and rollback path.
- Do not treat model output as completion evidence. State transitions, approvals, external
  actions, verification, and handoffs must stay on their deterministic authority paths.
- Do not add secrets, runtime databases, logs, generated bundles, or one-off test artifacts to
  Git. Use ignored state or temporary directories.
- Add or update focused tests for behavior changes. Separate fixture/offline evidence from live
  provider, browser, connector, or deployment acceptance.
- Update both `README.md` and `README.zh-CN.md` when public setup, naming, or product behavior
  changes.

## Translations (zh-CN / en-US)

Xuanwu ships in Simplified Chinese and English. User-facing text never goes inline in code; add a key to both catalogs instead.

- **Web** (`frontend/`): call `tx('key')` (or `txParts('key', { name: <strong>…</strong> })` for sentences with embedded elements). Keys live in `src/i18n/zh-CN/` and `src/i18n/en-US/`; `src/i18n/hardcodedText.test.js` fails on new inline Chinese. Changing the language reloads the page.
- **Backend** (`backend-ts/`): call `bt("key", vars)` from `src/i18n/text.ts`; catalogs are `src/i18n/{zh-CN,en-US}/strings/*.json`. Text follows the system language (`PUT /api/i18n`). Model prompts, SQL and data that other code matches on stay as they are. Don't call `bt()` at module top level; wrap such constants in a function.
- **Mobile** (`mobile/`): call `tr('key')` from `lib/l10n/l10n.dart`; catalogs are `lib/l10n/strings_{zh,en}.dart`. The app follows the hub language from `app.meta.v1`. Decide card behavior from `intent` / fact `key`, never from the (translated) `label`.

Every catalog test checks that both languages have the same keys and `{placeholders}`, and that the English copy has no Chinese.

## Verification

Run checks proportional to the change. The release baseline is:

```bash
cd backend-ts && bun test --timeout 60000
cd ../frontend && npm run lint && npm run build
cd .. && node scripts/repository-hygiene-audit.mjs --json
git diff --check
```

For end-to-end contract changes, also run:

```bash
bun scripts/run-golden-journeys.ts
```

## Pull requests

Explain the problem, scope, compatibility impact, verification commands and results, and any
remaining live acceptance. Link the relevant issue or ADR. Keep unrelated cleanup out of the
same pull request.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion
in Xuanwu is licensed under the [Apache License 2.0](LICENSE), without additional terms or
conditions, as described in Section 5 of the license. Mark material that is not intended as a
contribution clearly in writing.
