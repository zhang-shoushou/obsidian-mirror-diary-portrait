# Release notes / 发布说明

## 1.0.1 — First community release preparation (2026-12-21)

This is the first version prepared for submission to the Obsidian Community directory. The historical `1.0.0` tag is kept unchanged; no remote tag, GitHub release, or community submission was created during preparation.

### Release / metadata / engineering

- Bumped plugin version to `1.0.1` in `manifest.json`, `package.json`, `package-lock.json`, and `versions.json`.
- Manifest updated for the community directory: ID remains `mirror-diary-portrait`; display name is `Mirror Diary Portrait` (Basic Latin); English action description; author `zhang-shoushou`; `authorUrl` set; `minAppVersion` set to `1.12.7`; `isDesktopOnly: false`; no `fundingUrl`.
- `package.json` / `package-lock.json` license normalized to SPDX `0BSD`; `LICENSE` copyright attribution retained.
- Integrated remote `main`, local commit `3b37ff1`, and all previously uncommitted/local source files into a clean release tree; removed the stale `plugin` gitlink that had no `.gitmodules`.
- Removed sample-plugin documentation (`AGENTS.md`) and outdated internal design drafts/figures under `doc/`; added official bilingual READMEs, release notes, and rendered screenshots.
- `npm run lint` passes with **0 errors** (remaining 18 warnings are the official lint plugin's sentence-case notices for the brand name “DeepSeek”/“API Key” and its 1.13+ settings-search API suggestion; no lint rules were suppressed or relaxed). `npm run build` passes.
- Replaced inline static styles flagged by the Obsidian lint rules with CSS classes in `styles.css` and CSS custom properties for dynamic values; converted settings headings to `Setting.setHeading()`; cleaned unused imports/assertions and console `log` calls; switched to `window` timers.
- Added theme-probe removal on unload.

### Privacy and correctness hardening (kept/verified in 1.0.1)

- **Saving isolation:** settings and portrait data are parsed and serialized separately (`pickSettings` / `parseStoredState` / `serializeStoredState`); saves are serialized through one queue; old settings snapshots can no longer overwrite portrait data, and load-failure protection stops writes before a successful load.
- **Explicit cloud consent:** `autoAnalyze`, `aiEnhancedAnalysis`, and `deepseekConsent` default to off; an old key or enabled flag no longer implies consent. Automatic analysis and each AI batch re-check switches/consent/key.
- **Midnight job** now respects `启用自动分析` and consent.
- **Diary folder boundary:** folder paths are normalized with `normalizePath` and matched with a path boundary (`日记` no longer matches `日记本`).
- **Chat model and non-thinking mode:** chat now uses `deepseek-flash` (DeepSeek's current pricing page no longer lists `deepseek-chat`) and both analysis and chat explicitly send `thinking: { type: "disabled" }`. `deepseek-flash` enables thinking mode by default, which would consume the output budget; analysis keeps `max_tokens: 8000` fully available for JSON (with existing truncation split/retry), and chat keeps `max_tokens: 2000` for its non-thinking answer. The chat disclosure and tests were updated accordingly.
- **Chat request body:** the current question is appended once; the temporary “思考中...” placeholder is excluded from history; API error messages are surfaced.
- **Invalid AI JSON:** parse failures now throw instead of silently succeeding with an empty portrait; all-failed runs keep existing data and do not mark entries analyzed.
- **Deletion-only scans:** an empty AI target list no longer falls back to sending every diary.
- **Chat “去设置” button** now opens the plugin settings tab.
- **Key input / storage disclosure:** settings and README state that the API key is stored in plain text in `data.json` and that clearing the field stops all DeepSeek requests.
- **Account/network scope:** only DeepSeek `https://api.deepseek.com/v1/chat/completions` is contacted; no telemetry, ads, remote code, or auto-update. No cloud model was called during preparation.

### Verification summary

- `npm run lint`: exit 0 (0 errors, 18 warnings).
- `npm run build`: exit 0 (`tsc --noEmit` + esbuild production); `node --check main.js` passes.
- Release assets: `main.js`, `manifest.json`, `styles.css`; install zip; `SHA256SUMS.txt`; screenshots rendered with fictional Chinese sample data; isolated acceptance harness covering first install, no-key mode, local analysis, folder boundary, authorization/revocation, chat payload, invalid AI response, upgrade data preservation, unload/re-enable, and key clearing — all 7/7 passed.
- Real Obsidian app / real mobile devices were not run during preparation because the user's live Obsidian instance was active and no isolated profile was available; browser-harness limits are documented in the acceptance report.

See `README.md` / `README.zh-CN.md` for complete installation, configuration, usage, storage, network, and deletion instructions.
