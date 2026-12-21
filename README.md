# Mirror Diary Portrait

**English** | [简体中文](README.zh-CN.md)

Mirror Diary Portrait (Chinese UI name: **镜像 · 日记画像系统**) is a local-first Obsidian plugin that analyzes dated Markdown diary entries to reveal emotional patterns, relationships, and self-discipline themes. It can run entirely locally with rule-based analysis, or optionally use your own DeepSeek API key for AI-enhanced analysis and a diary-portrait chat.

- Plugin ID: `mirror-diary-portrait`
- Version: `1.0.1`
- Author: [zhang-shoushou](https://github.com/zhang-shoushou)
- Minimum Obsidian version: `1.12.7`
- License: [0BSD](LICENSE)

> **Screenshots below use fictional Chinese sample data** generated for documentation. No real diary, key, or backup was used.

![Dashboard overview](docs/screenshots/01-dashboard-light.png)

## Features

- **Dashboard review** — starts with one evidence-backed review card showing the date, emotion, reason, diary excerpt, and actions to open the original diary or jump to the timeline. Expand **更多 (More)** for active insights, archived insights, emotional trends, emotion tags, self-discipline summary, behavior patterns, and panel shortcuts.
- **Relationship graph** — people detected from real interactions in diary entries, with emotional distance, mention timeline, and a pending-identity confirmation panel for ambiguous names/aliases.
- **Emotional timeline** — daily emotion, reason/system note, trigger events, diary excerpts, turning points, milestones, and a “changes only” filter.
- **Self-discipline board** — three columns (`坚持中` / `反复出现但未执行` / `已内化`) with weekly execution mini-bars.
- **Insight questions & corrections** — the portrait asks reflective questions; you can correct any inference (`不对，不是这样`) and review all corrections in the correction log.
- **Chat with the portrait** — ask questions about your own diary portrait. Every request is triggered only by you clicking Send, pressing Enter, or clicking a suggested question.
- **Local and optional AI analysis** — rule-based local analysis works offline. AI-enhanced analysis and chat require your own DeepSeek API key and (for analysis uploads) explicit consent.
- **Chinese UI, light/dark themes** — the in-app UI and AI prompts are Chinese; the visual theme follows Obsidian light/dark variables defined in `styles.css`.

| Dark dashboard (expanded) | Relationship graph |
| --- | --- |
| ![Dark dashboard](docs/screenshots/02-dashboard-dark.png) | ![Relationship graph](docs/screenshots/03-relationship-graph.png) |

| Emotional timeline | Chat |
| --- | --- |
| ![Emotional timeline](docs/screenshots/04-emotional-timeline.png) | ![Chat](docs/screenshots/05-insight-chat.png) |

| Self-discipline board | Settings & privacy disclosure |
| --- | --- |
| ![Self-discipline board](docs/screenshots/06-discipline-board.png) | ![Settings](docs/screenshots/07-settings-privacy.png) |

## Installation

### Manual installation (current release assets)

1. Locate your vault folder and open `.obsidian/plugins/` (create `plugins` if needed).
2. Create a folder named `mirror-diary-portrait`.
3. Copy these three release files into that folder:
   - `main.js`
   - `manifest.json`
   - `styles.css`
4. Reload/restart Obsidian, open **Settings → Community plugins**, disable Restricted mode if necessary, and enable **Mirror Diary Portrait**.
5. The plugin adds a ribbon icon (scan-eye), a status-bar item, commands prefixed with `mirror-`, and a settings tab.

> Version `1.0.1` is prepared for the first community release. The older `1.0.0` tag is kept unchanged and points to the repository's template history; do not install a release built from that tag.

### Build from source

Requires Node.js 20, 22, or 24.

```bash
npm ci
npm run lint
npm run build
```

`npm run build` runs `tsc -noEmit -skipLibCheck` and esbuild production build, producing `main.js` in the repository root. Release assets are only `main.js`, `manifest.json`, and `styles.css`; do not upload `node_modules`, `src`, `docs`, or `data.json`.

## Configuration

Open **Settings → Community plugins → Mirror Diary Portrait**.

| Setting (UI label) | Default | What it controls |
| --- | --- | --- |
| **日记文件夹路径** (Diary folder path) | empty | Folder to scan for dated Markdown files. Empty scans the whole vault for files whose basename starts with `YYYY-MM-DD`. Paths are normalized, and matching respects directory boundaries (`日记` does not match `日记本`). If a non-empty folder does not exist, scanning stops. |
| **启用自动分析** (Enable automatic analysis) | off | When on, diary file `create`/`modify` events (about 0.5 s debounce) and a daily 00:00 check trigger analysis. When off, no automatic trigger runs; manual analysis still works. |
| **发现洞察时通知** (Notify on new insights) | on | Shows a Notice when a scan finds new unacknowledged insights. Local only. |
| **DeepSeek API Key** | empty | Your DeepSeek API key, obtained from <https://platform.deepseek.com>. Stored in **plain text** in this plugin's `data.json`. Typing a key does **not** send anything and does **not** count as consent. Clear this field to stop all DeepSeek requests. |
| **允许云端发送（授权给 DeepSeek）** (Allow cloud sending / consent) | off | Explicit consent for **analysis** uploads. Only when this is on, AI-enhanced analysis is on, and a key is present will diary content be sent to DeepSeek. Turning it off stops subsequent analysis batches. This switch does **not** control chat (see below). |
| **AI 增强分析** (AI-enhanced analysis) | off | When on with a key **and** cloud consent, analysis uses DeepSeek. Otherwise analysis runs locally only. Turning this off stops all analysis network requests. |

### How analysis chooses local vs AI

- **Automatic triggers** (file created/modified, or daily 00:00) run only when `启用自动分析` is on.
  - AI-enhanced on + key present + cloud consent on → DeepSeek AI analysis.
  - AI-enhanced on + key present + cloud consent off → automatic analysis pauses and shows a consent reminder; nothing is uploaded and no local auto-result is produced.
  - AI-enhanced off or no key → local rule-based analysis (no network).
- **Manual analysis** (`立即分析日记` / `重新分析全部日记` / commands / dashboard refresh):
  - AI-enhanced on + key present + cloud consent on → DeepSeek AI analysis.
  - AI-enhanced on + key present + cloud consent off → local analysis only, with a notice that cloud sending is not authorized.
  - AI-enhanced off or no key → local analysis only.
- **Chat with the portrait** checks only for a non-empty API key and sends only when you click Send / press Enter / click a suggested question. It is intentionally independent of the `AI 增强分析` toggle and the analysis consent switch, as stated in the settings and chat disclosures. Clearing the API key disables chat too.
- Turning off `启用自动分析`, `AI 增强分析`, `允许云端发送`, or clearing the API key is re-checked before each automatic task and before each analysis batch request.

## Usage

1. **Write diaries as Markdown files** whose basename starts with a date, e.g. `2026-12-06.md` or `2026-12-06 复盘.md`, in your vault (optionally restrict to a folder). Files under `templates/` or `template/` are excluded. Frontmatter `date`, `created`, and `tags` are read; inline `#tags` are also recognized. Frontmatter is removed before analysis; the diary body is used.
2. **Open the plugin** from the ribbon icon, status bar (`镜像 · 画像`), or command palette:
   - `打开画像总览` (dashboard)
   - `打开关系网络` (relationship graph)
   - `打开情绪时间线` (emotional timeline)
   - `打开自我规训看板` (self-discipline board)
   - `与画像对话` (chat)
   - `打开纠正记录` (correction log)
   - `立即分析日记（增量）` / `重新分析全部日记`
   - `配置 DeepSeek Key（打开插件设置）`
3. **Run analysis** manually, or enable automatic analysis. With no key or AI off, all analysis is local and offline.
4. **Review and correct** — open a person node to see mentions and identity history; correct any insight with `不对，不是这样`; review archived insights, corrections, timeline, and self-discipline board.
5. **Chat (optional)** — after entering a key, open `与画像对话`, type a question, or click Send / press Enter / click a suggested question. Chat messages exist only in the open view's memory and are not written to `data.json`; closing/reloading the view clears them.

### Screenshots

All screenshots in `docs/screenshots/` were rendered from the real compiled `main.js` and `styles.css` with fictional Chinese sample data in an isolated Chromium harness with an Obsidian API shim. No real vault, `data.json`, diary, backup, or API key was opened or sent.

## Network use and privacy disclosure

This section is the required network/data disclosure. Details are also shown in the plugin settings and chat view.

### Remote service used

The **only** remote service is DeepSeek's chat-completions API:

- URL: `https://api.deepseek.com/v1/chat/completions` (HTTPS)
- Authentication: `Authorization: Bearer <your API key>` header
- The text link `https://platform.deepseek.com` in settings only opens the DeepSeek platform; the plugin itself does not request it.
- There is **no telemetry, no advertising, no remote script loading, no auto-update, and no other server**. No third-party runtime dependencies are bundled; `main.js` only `require`s `obsidian`.

### Analysis requests (AI-enhanced analysis only)

When analysis uses AI (AI-enhanced on + key + cloud consent on):

- **Triggered by:** enabled automatic analysis on diary `create`/`modify` (about 0.5 s debounce), daily 00:00 check, manual analysis buttons/commands, or a first-time build/`analysisVersion` upgrade scan.
- **Scanned files:** Markdown files in the configured diary folder (or whole vault when the folder is empty) whose basename starts with `YYYY-MM-DD`, excluding `templates`/`template` folders. Deletions/renames are not watched as events; removed files are cleaned up during the next scan.
- **Sent per entry:** the diary date (`YYYY-MM-DD`) and the body after stripping leading frontmatter, truncated to the **first 800 characters** per entry, with newlines collapsed/trimmed. Inline `#tags` inside the body are part of the body and may be sent; the frontmatter block itself is not sent.
- **Batching:** at most **15 entries** and **12,000 characters** of body text per request; larger sets are split into multiple requests.
- **Not sent:** other vault files, plugin settings, API key in the request body (key is only in the header), person profiles, corrections, portrait summaries, or chat history. The fixed system prompt describing the JSON analysis schema is sent with each request.
- **Model/parameters:** `model: "deepseek-flash"`, `temperature: 0.7`, `max_tokens: 8000`, `thinking: { type: "disabled" }`, `response_format: { type: "json_object" }`. DeepSeek's `deepseek-flash` enables thinking mode by default (with high effort), which would consume the output budget before any JSON is produced; analysis therefore explicitly disables thinking via the official `thinking` parameter, keeping the 8,000-token output budget for the final JSON object. The prompt also contains the word “JSON” and an example schema as required by DeepSeek JSON Output.
- **Failure behavior:** batches retry by splitting when output is truncated/empty/invalid JSON; if all batches fail, existing portrait data is kept and an error notice is shown. Only dates whose batches succeeded are marked analyzed, so failed entries are retried next time. Cloud consent and switches are re-checked before every batch.
- **Cost:** API usage may incur charges on your DeepSeek account. Monitor your usage and quota.

### Chat requests

When you send a message in **与画像对话** (requires a non-empty API key):

- **Triggered only by:** clicking `发送`, pressing Enter in the input, or clicking a suggested question.
- **Sent:**
  - A Chinese system prompt describing the portrait, including: total diary count; top 5 people by mention count (name, mention count, emotional tone); all self-discipline instruction texts and statuses; all behavior-pattern titles; unanswered insight questions; last 5 corrections (each inference and correction truncated to 50 characters); last 5 timeline entries (date + stored diary excerpt up to 80 characters).
  - Up to the last 10 real conversation messages (you/assistant/insight mapped to assistant) and your current question once. The temporary “思考中...” placeholder and the current question are not duplicated in the payload.
- **Model/parameters:** `model: "deepseek-flash"`, `temperature: 0.7`, `max_tokens: 2000`, `thinking: { type: "disabled" }`. `deepseek-chat` is no longer listed on DeepSeek's current pricing/model page; both analysis and chat use `deepseek-flash`. Chat explicitly selects non-thinking mode with the official `thinking` parameter so reasoning tokens do not consume the 2,000-token answer budget and the reply content is returned.
- **Not sent:** full diary bodies beyond the stored excerpts, your API key in the body (only in the header), or your local identity archive.
- **Storage:** chat messages are kept only in memory for the open view; they are not saved to `data.json`. Closing or reloading the view discards them.

### Local data storage

All plugin data is stored in one file inside your vault:

```text
<vault>/.obsidian/plugins/mirror-diary-portrait/data.json
```

It contains:

- **Settings:** `diaryFolderPath`, `autoAnalyze`, `notifyOnInsight`, `deepseekApiKey` (**plain text**), `aiEnhancedAnalysis`, `deepseekConsent`.
- **Diary entries:** for every analyzed diary, a full copy of the body after stripping frontmatter (not just an excerpt), plus path, date, tags, frontmatter, detected emotion words, self-discipline instructions, mentioned names, content hash, and last analyzed time.
- **Portrait data:** people profiles with mention context snippets, emotional timeline (daily entries with diary excerpt up to 80 characters, system note, reason, trigger events, evidence; milestones; turning points), behavior patterns, self-discipline items, insight questions (including archived/resolved items), corrections (up to the most recent 100), up to 20 portrait snapshots (each snapshot contains relationship/timeline/patterns/disciplines/insights data), and local identity state (confirmed aliases, identity events, pending/decided cases).

Important consequences:

- The data file is **not encrypted**. It can contain sensitive diary content, relationship information, and your **plain-text API key**.
- `data.json` lives inside your vault. If your vault is synced (for example iCloud, Obsidian Sync, Dropbox) or backed up, `data.json` may be copied/synced along with it. Treat backups and shared vaults accordingly and never share `data.json` publicly.
- The plugin does **not** modify, rename, or delete your diary files, and it does **not** create separate backup files; snapshots are stored inside `data.json`.
- The API key is sent only in the `Authorization` header to `https://api.deepseek.com`; plugin code does not intentionally log the key.

### How to delete your data

| What to delete | How | Effect |
| --- | --- | --- |
| DeepSeek API key | Open plugin settings and clear the **DeepSeek API Key** field (the change is saved immediately). | All DeepSeek requests (analysis and chat) stop. Other portrait data remains. |
| Stop automatic analysis / cloud use | Turn off **启用自动分析**, **AI 增强分析**, and/or **允许云端发送（授权给 DeepSeek）**. | Stops the corresponding triggers/requests. Local data remains. |
| Individual diary from analysis | Delete or rename the diary file in the vault, then run a scan/analysis. | The removed entry is cleaned from `entries`; patterns, disciplines, insights, corrections, and snapshots can remain until the whole data file is deleted. Deletion/rename is not watched in real time. |
| All plugin data (portrait + settings + key) | Disable/uninstall the plugin, then manually delete `<vault>/.obsidian/plugins/mirror-diary-portrait/data.json` (or the whole `mirror-diary-portrait` folder). | Resets the plugin to first-run state. Obsidian may or may not remove the plugin folder on uninstall; verify and delete `data.json` manually if you need to be sure. |
| Chat conversation | Close/reload the chat view. | Chat messages are in-memory only and are not persisted. |

Uninstalling or disabling the plugin does not require deleting your diary files; the plugin never modified them. To remove the plugin completely, disable it in **Community plugins**, uninstall it if installed from the directory, and delete the `mirror-diary-portrait` plugin folder.

## Privacy checklist

- No telemetry, analytics, ads, or remote code.
- No access to files outside your vault; only Obsidian Vault API reads Markdown files, and plugin data is read/written through Obsidian's `loadData`/`saveData`.
- No network call on startup, on first install, with no key, with AI disabled, or with cloud consent off.
- DeepSeek sending scope, models, switches, storage, and deletion are disclosed above and in the settings/chat UI.
- AI output may be inaccurate; it is not medical, psychological, or legal advice. Third-party DeepSeek terms and privacy policies apply to data you choose to send.

## Known limitations

- Desktop Obsidian `1.12.7` is the target for this release; the package is prepared in an isolated acceptance harness, and real mobile devices (iOS/Android) have not been device-tested. `isDesktopOnly` is `false` and the layout has responsive CSS, but verify on your device before relying on it.
- On mobile/touch, the relationship graph supports pinch-zoom and toolbar buttons; single-finger canvas panning is mouse-drag based.
- Analysis scans Markdown files with `vault.read` and reads every dated diary on a scan; large vaults may take time, and `data.json` contains full body copies plus up to 20 snapshots.
- AI analysis sends only the first 800 characters per entry and applies a fixed JSON schema; local analysis uses Chinese keyword/person rules and may miss nuances or names.
- Analysis-triggered deletion cleanup occurs on the next scan, not immediately when a file is deleted.
- The plugin UI is Chinese only; the manifest name/description are English for the community directory.
- You need your own DeepSeek API key and account for AI analysis and chat; local rule-based analysis works without any account or network.
- No “clear all data” button is included in 1.0.1; use the deletion methods above.

## License

This project is licensed under **0BSD**. See [LICENSE](LICENSE).

The `LICENSE` file retains the original copyright notice `Copyright (C) 2020-2025 by Dynalist Inc.` from the Obsidian sample plugin template this repository was started from, as required by that license. Plugin-specific code and documentation are maintained by `zhang-shoushou` (2026). This is an independent community plugin and is not affiliated with or endorsed by Obsidian or DeepSeek. “Obsidian” is used only to describe compatibility; the plugin name does not include the Obsidian trademark. No donations are requested and no `fundingUrl` is set.
