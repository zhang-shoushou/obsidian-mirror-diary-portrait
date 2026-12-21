// ============================================================
// 镜像 · 日记画像系统 — 主入口
// ============================================================

import {
	Notice,
	Plugin,
	TFile,
	Modal,
	App,
	WorkspaceLeaf,
	normalizePath,
	type EventRef,
} from 'obsidian';
import {
	canSendAnalysis,
	decideAnalysisRoute,
	DEFAULT_SETTINGS,
	MirrorPluginSettings,
	MirrorSettingTab,
	type AnalysisOrigin,
} from './settings';
import { parseDiaryEntry, hashContent, stripFrontmatter } from './parser';
import { runFullAnalysis } from './analysis';
import { parseStoredState, serializeStoredState, recordPortraitSnapshot, addCorrection } from './store';
import { runAIAnalysis, ANALYSIS_VERSION, AIAnalysisCancelledError } from './ai-analysis';
import {
	applyIdentityDecision,
	applyLocalIdentityEvidence,
} from './identity';
import type { PluginData, InsightQuestion, DiaryEntry, IdentityDecision } from './types';

import { DashboardView, DASHBOARD_VIEW_TYPE } from './views/dashboard';
import { RelationshipGraphView, RELATION_VIEW_TYPE } from './views/relationship-graph';
import { EmotionalTimelineView, TIMELINE_VIEW_TYPE } from './views/emotional-timeline';
import { InsightChatView, CHAT_VIEW_TYPE } from './views/insight-chat';
import { DisciplineBoardView, DISCIPLINE_VIEW_TYPE } from './views/discipline-board';
import { CorrectionLogView, CORRECTION_VIEW_TYPE } from './views/correction-log';
import { getTheme, destroyThemeProbe } from './theme';

/** 动态 workspace 自定义事件回调：参数由各事件自行声明，返回值由调用方忽略 */
type AnyEventCallback = (...args: never[]) => unknown;

/** 合并 iCloud / 外部同步触发的连续 modify/create 事件，避免逐文件重复解析与保存 */
const FILE_CHANGE_DEBOUNCE_MS = 500;
const DATA_LOAD_TIMEOUT_MS = 30000;

/** 插件自己的主区视图类型：用于复用同一个主编辑区镜像标签，避免每点一项堆一个标签 */
const MIRROR_VIEW_TYPES: readonly string[] = [
	DASHBOARD_VIEW_TYPE,
	RELATION_VIEW_TYPE,
	TIMELINE_VIEW_TYPE,
	CHAT_VIEW_TYPE,
	DISCIPLINE_VIEW_TYPE,
	CORRECTION_VIEW_TYPE,
];

/**
 * 判断一个文件是否真的是日记。
 * 排除两类噪声：Templates 目录下的模板（正文里是 {{date}} 占位符），
 * 以及文件名不是日期格式的笔记（随手记、索引页等）。
 */
function isDiaryFile(file: TFile): boolean {
	if (/(^|\/)templates?(\/|$)/i.test(file.path)) return false;
	// 允许 "2026-11-26.md"、"2026-11-26 复盘.md" 这类以日期开头的命名
	return /^\d{4}-\d{2}-\d{2}/.test(file.basename);
}

/** 规范化用户填写的日记目录；空串代表整个 vault */
function normalizeDiaryFolder(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return '';
	const normalized = normalizePath(trimmed).replace(/^\/+|\/+$/g, '');
	return normalized === '.' ? '' : normalized;
}

/** 目录边界匹配：避免 "日记" 误匹配同前缀的 "日记本" */
function isInDiaryFolder(filePath: string, folderPath: string): boolean {
	return filePath === folderPath || filePath.startsWith(`${folderPath}/`);
}

export default class MirrorPlugin extends Plugin {
	settings!: MirrorPluginSettings;
	data!: PluginData;
	/** 设置与画像的首次加载 promise，供所有依赖它们的操作 await */
	private _settingsReady: Promise<void> = Promise.resolve();
	private _dataReady: Promise<void> = Promise.resolve();
	/** 首次加载是否已结束（成功或失败）；用于文件事件在加载期间不误判默认开关 */
	private _loadFinished = false;
	/** 设置与画像共用 data.json，所有写入在这里串行执行，避免交错保存用旧快照覆盖新值 */
	private _saveQueue: Promise<boolean> = Promise.resolve(true);
	/** 加载失败后的重试只跑一个，避免多个读写入口重复加载/覆盖 */
	private _retryLoad: Promise<boolean> | null = null;
	/** 所有会改动画像数据的分析任务串行执行，防止并发解析与覆盖保存 */
	private _analysisQueue: Promise<void> = Promise.resolve();
	/** 待处理的日记文件变更（按路径去重） */
	private _pendingFileChanges = new Map<string, TFile>();
	private _fileChangeTimer: number | null = null;
	/** 等待合并执行的扫描请求（同一时刻只排一次扫描） */
	private _pendingScan: {
		force: boolean;
		origin: AnalysisOrigin;
		localOnly: boolean;
		resolvers: Array<(changed: boolean) => void>;
	} | null = null;
	/** 旧版未授权自动发送的提示只弹一次，授权/关闭后重置 */
	private _consentBlockedNotified = false;

	async onload() {
		// 先用默认数据初始化，不阻塞启动
		this.settings = { ...DEFAULT_SETTINGS };
		this.data = parseStoredState(null).data;
		// 只读一次 data.json，同时恢复设置与画像（带超时，不阻塞 UI）。
		// 保存 promise 引用：任何要用到设置/画像的操作都必须先等它完成，
		// 否则启动瞬间点刷新会拿到默认设置（日记目录为空 → 扫描整个库）。
		const loadReady = this.loadAllDataAsync();
		this._settingsReady = loadReady;
		this._dataReady = loadReady;

		// ---- 注册视图 ----
		this.registerView(DASHBOARD_VIEW_TYPE, (leaf) => new DashboardView(leaf, this.data));
		this.registerView(RELATION_VIEW_TYPE, (leaf) => new RelationshipGraphView(leaf, this.data));
		this.registerView(TIMELINE_VIEW_TYPE, (leaf) => new EmotionalTimelineView(leaf, this.data));
		this.registerView(CHAT_VIEW_TYPE, (leaf) => new InsightChatView(leaf, this, this.data));
		this.registerView(DISCIPLINE_VIEW_TYPE, (leaf) => new DisciplineBoardView(leaf, this.data));
		this.registerView(CORRECTION_VIEW_TYPE, (leaf) => new CorrectionLogView(leaf, this.data));

		// ---- 自定义事件（通过 workspace.on 的动态类型，统一用 registerEvent 管理生命周期） ----
		const ws = this.app.workspace as unknown as {
			on: (name: string, callback: AnyEventCallback) => EventRef;
			trigger: (name: string, ...args: unknown[]) => void;
			onLayoutReady: (callback: () => void) => void;
		};

		this.registerEvent(ws.on('mirror:open-relation-detail', async (personName: string) => {
			const leaf = await this.activateView(RELATION_VIEW_TYPE);
			if (!leaf) return;
			window.setTimeout(() => {
				if (leaf.view instanceof RelationshipGraphView) {
					leaf.view.updateData(this.data);
					leaf.view.selectPerson(personName);
				}
			}, 400);
		}));

		this.registerEvent(ws.on('mirror:open-chat', (q: InsightQuestion) => {
			void this.activateView(CHAT_VIEW_TYPE).then((leaf) => {
				if (leaf?.view instanceof InsightChatView) leaf.view.setInitialQuestion(q);
			});
		}));

		this.registerEvent(ws.on('mirror:open-correction', (payload: { original: string; dimension: string }) => {
			new CorrectionModal(this.app, (correction: string) => {
				this.data = addCorrection(this.data, payload.original, correction, payload.dimension);
				void this.savePluginData();
				new Notice('感谢你的纠正——画像会更准确地理解你。');
			}).open();
		}));

		this.registerEvent(ws.on('mirror:open-view', async (viewType: string) => {
			if (typeof viewType === 'string' && viewType.length > 0) {
				await this.activateView(viewType);
			}
		}));

		this.registerEvent(ws.on('mirror:open-settings', () => {
			void this.openPluginSettings();
		}));

		// 主题 / 片段 CSS 变化：让所有已打开视图按新的日/夜变量重绘（隐藏视图仍由 gate 拦截）
		this.registerEvent(this.app.workspace.on('css-change', () => {
			this.refreshAllViews(true);
		}));

		// ---- 左侧栏按钮 ----
		this.addRibbonIcon('scan-eye', '打开画像总览', () => {
			void this.activateView(DASHBOARD_VIEW_TYPE);
		});
		// ---- 状态栏 ----
		const statusBar = this.addStatusBarItem();
		statusBar.setText('镜像 · 画像');
		statusBar.onclick = () => { void this.activateView(DASHBOARD_VIEW_TYPE); };

		// ---- 命令 ----
		this.addCommand({
			id: 'mirror-open-dashboard',
			name: '打开画像总览',
			callback: () => this.activateView(DASHBOARD_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-open-relations',
			name: '打开关系网络',
			callback: () => this.activateView(RELATION_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-open-timeline',
			name: '打开情绪时间线',
			callback: () => this.activateView(TIMELINE_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-open-chat',
			name: '与画像对话',
			callback: () => this.activateView(CHAT_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-open-discipline',
			name: '打开自我规训看板',
			callback: () => this.activateView(DISCIPLINE_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-analyze-now',
			name: '立即分析日记（增量）',
			callback: async () => {
				await this.runAnalysis(false);
			},
		});

		this.addCommand({
			id: 'mirror-reanalyze-all',
			name: '重新分析全部日记（会重算所有画像）',
			callback: async () => {
				await this.runAnalysis(true);
			},
		});

		this.addCommand({
			id: 'mirror-open-corrections',
			name: '打开纠正记录',
			callback: () => this.activateView(CORRECTION_VIEW_TYPE),
		});

		this.addCommand({
			id: 'mirror-open-settings',
			name: '配置 DeepSeek Key（打开插件设置）',
			callback: async () => {
				await this.openPluginSettings();
			},
		});

		// ---- 文件监听（先入队去抖，设置与数据恢复后再按批处理） ----
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (file instanceof TFile) this.queueFileChange(file);
			}),
		);

		this.registerEvent(
			this.app.vault.on('create', (file) => {
				if (file instanceof TFile) this.queueFileChange(file);
			}),
		);

		// ---- 设置面板 ----
		this.addSettingTab(new MirrorSettingTab(this.app, this));

		// 监听手动刷新事件（dashboard 刷新按钮触发）
		// 刷新走增量：只处理有变化的日记，没变化就什么都不做。
		// 这样反复点刷新不会得到一套全新的结果，历史洞察也不会被冲掉。
		this.registerEvent(ws.on('mirror:refresh-analysis', async () => {
			await this.performManualAnalysis(false, false);
		}));

		// 视图里直接改动数据后（如标记洞察已读）需要落盘。
		// 之前面板触发这个事件但没人监听，导致"承认过"的状态其实没存下来。
		this.registerEvent(ws.on('mirror:save-data', async () => {
			await this.savePluginData();
		}));

		// 关系图「人物待确认」里的确认候选 / 选择其他人物 / 暂不确定：本地落盘，人工优先
		this.registerEvent(ws.on('mirror:identity-decide', async (decision: IdentityDecision) => {
			if (!applyIdentityDecision(this.data, decision)) return;
			await this.savePluginData();
		}));

		// 面板上点"最近变化"或某个柱子跳到时间线看完整原因
		// 带 date 时滚到那一天并高亮，不带就是普通打开
		this.registerEvent(ws.on('mirror:open-timeline', async (payload?: { date?: string }) => {
			const leaf = await this.activateView(TIMELINE_VIEW_TYPE);
			if (payload?.date && leaf) {
				const day = payload.date;
				// 视图刚打开时还没渲染完，等一拍再定位
				window.setTimeout(() => {
					if (leaf.view instanceof EmotionalTimelineView) leaf.view.setFocusDay(day);
				}, 400);
			}
		}));

		// 每夜 00:00 自动更新画像
		this.scheduleMidnightAnalysis();
	}

	onunload(): void {
		if (this._midnightTimer !== null) {
			window.clearTimeout(this._midnightTimer);
			window.clearInterval(this._midnightTimer);
			this._midnightTimer = null;
		}
		if (this._fileChangeTimer !== null) {
			window.clearTimeout(this._fileChangeTimer);
			this._fileChangeTimer = null;
		}
		this._pendingFileChanges.clear();
		destroyThemeProbe();
	}

	/** 只读一次 data.json：同时恢复设置与画像，避免启动时重复读取和解析大文件。 */
	private async loadAllDataAsync(): Promise<void> {
		this._loadFailed = false;
		let timeoutId: number | null = null;
		try {
			const timeout = new Promise<null>((_, reject) => {
				timeoutId = window.setTimeout(() => reject(new Error('TIMEOUT')), DATA_LOAD_TIMEOUT_MS);
			});
			const raw = await Promise.race([this.loadData() as Promise<unknown>, timeout]);
			const parsed = parseStoredState(raw);
			// 配置与业务数据只从各自字段解析；历史缓存里的清理在内存完成，
			// 不修改原 data.json、不触发联网重算，下次正常保存才落盘。
			this.settings = parsed.settings;
			this.data = parsed.data;
		} catch {
			// 读超时只代表这次没读到，并不代表历史数据不存在。
			// 标记住，任何写操作都要先确认，避免用空数据覆盖掉真正的画像。
			console.warn('[镜像] 数据加载超时，使用默认数据启动');
			this._loadFailed = true;
			const empty = parseStoredState(null);
			this.settings = empty.settings;
			this.data = empty.data;
		} finally {
			if (timeoutId !== null) window.clearTimeout(timeoutId);
		}
		this._loadFinished = true;
		this.refreshAllViews();
	}

	async waitUntilReady(): Promise<void> {
		await this._settingsReady;
		await this._dataReady;
	}

	/** 数据没成功读到就写入，会把历史清空。写入前必须确认一次。 */
	private async ensureDataLoaded(): Promise<boolean> {
		// 等首次加载真正结束，避免在默认数据上做判断
		await this.waitUntilReady();
		if (!this._loadFailed) return true;
		if (!this._retryLoad) {
			this._retryLoad = this.retryLoad().finally(() => { this._retryLoad = null; });
		}
		return this._retryLoad;
	}

	private async retryLoad(): Promise<boolean> {
		try {
			const fresh: unknown = await this.loadData();
			if (fresh && typeof fresh === 'object' && !Array.isArray(fresh)
				&& Array.isArray((fresh as Record<string, unknown>).entries)) {
				// 首次加载超时恢复后，设置与画像必须从同一份 data.json 一起恢复，
				// 否则后续保存会用默认设置覆盖用户配置。
				const parsed = parseStoredState(fresh);
				this.settings = parsed.settings;
				this.data = parsed.data;
				this._loadFailed = false;
				this.refreshAllViews();
				return true;
			}
		} catch {
			/* 仍然失败 */
		}
		return false;
	}

	/**
	 * 唯一的写入路径：所有保存（设置/画像/确认/纠正）都排进串行队列，
	 * 在轮到自己时才根据最新内存状态生成 payload，防止加载未完成、加载失败或交错保存覆盖数据。
	 */
	private persistAll(recordSnapshot: boolean): Promise<boolean> {
		const task = this._saveQueue.then(async (): Promise<boolean> => {
			if (!(await this.ensureDataLoaded())) {
				console.warn('[镜像] 数据未成功读取，已阻止写入以免覆盖历史');
				new Notice('镜像：数据读取失败，已暂停保存以免覆盖历史记录，请重启 Obsidian 后重试');
				return false;
			}
			try {
				if (recordSnapshot) recordPortraitSnapshot(this.data);
				const payload = serializeStoredState(this.data, this.settings);
				await this.saveData(payload);
				return true;
			} catch (err) {
				console.error('[镜像] 保存失败：', err);
				new Notice('镜像：保存失败，请检查磁盘或同步状态后重试');
				return false;
			}
		});
		this._saveQueue = task;
		return task;
	}

	/** 设置变更：先完成加载/重试，再应用到已加载的设置上并入队保存 */
	async setSettings(patch: Partial<MirrorPluginSettings>): Promise<boolean> {
		await this.waitUntilReady();
		if (this._loadFailed && !(await this.ensureDataLoaded())) {
			new Notice('镜像：数据读取失败，已暂停保存以免覆盖历史记录，请重启 Obsidian 后重试');
			return false;
		}
		Object.assign(this.settings, patch);
		if (patch.deepseekConsent !== undefined || patch.aiEnhancedAnalysis === false) {
			this._consentBlockedNotified = false;
		}
		return this.persistAll(false);
	}

	async savePluginSettings(): Promise<boolean> {
		return this.persistAll(false);
	}

	async savePluginData(): Promise<boolean> {
		const saved = await this.persistAll(true);
		this.refreshAllViews();
		return saved;
	}

	/** 文件变更先按路径入队并去抖，等设置/数据就绪后在分析队列里按批处理。 */
	private queueFileChange(file: TFile): void {
		if (file.extension !== 'md') return;
		// 加载完成后关闭自动分析就不入队；加载期间的变更先入队，等就绪后再判断
		if (this._loadFinished && !this.settings.autoAnalyze) return;
		this._pendingFileChanges.set(file.path, file);
		if (this._fileChangeTimer !== null) window.clearTimeout(this._fileChangeTimer);
		this._fileChangeTimer = window.setTimeout(() => {
			this._fileChangeTimer = null;
			if (this._loadFinished && !this.settings.autoAnalyze) {
				this._pendingFileChanges.clear();
				return;
			}
			void this.enqueueAnalysis(async () => {
				await this.waitUntilReady();
				if (!this.settings.autoAnalyze) {
					this._pendingFileChanges.clear();
					return;
				}
				await this.flushPendingFileChanges();
			}).catch(() => {});
		}, FILE_CHANGE_DEBOUNCE_MS);
	}

	/** 把同一批变更合并为一次解析、一次分析、一次保存，避免同步/连续保存引发重复工作。 */
	private async flushPendingFileChanges(): Promise<void> {
		const files = [...this._pendingFileChanges.values()];
		this._pendingFileChanges.clear();
		if (files.length === 0) return;

		// 设置和画像都加载完再判断自动分析与目录，避免启动早期用默认设置误判
		await this.waitUntilReady();
		if (!this.settings.autoAnalyze) return;
		if (!(await this.ensureDataLoaded())) return;

		const initialRoute = decideAnalysisRoute(this.settings, 'auto');
		if (initialRoute === 'skip-auto-off') return;
		if (initialRoute === 'need-consent') {
			this.notifyConsentRequired();
			return;
		}

		const folderPath = normalizeDiaryFolder(this.settings.diaryFolderPath);
		const prevEntries = this.data.entries;
		const nextEntries = prevEntries.slice();
		const changedEntries: DiaryEntry[] = [];
		for (const file of files) {
			if (!isDiaryFile(file)) continue;
			if (folderPath && !isInDiaryFolder(file.path, folderPath)) continue;

			let content: string;
			try {
				content = await this.app.vault.read(file);
			} catch {
				continue;
			}
			const bodyHash = hashContent(stripFrontmatter(content));
			const idx = nextEntries.findIndex(e => e.path === file.path);
			// 内容没变（例如只是光标移动触发的保存）→ 不必重算
			if (idx >= 0 && nextEntries[idx]!.contentHash === bodyHash) continue;

			const entry = parseDiaryEntry(file, content);
			if (idx >= 0) {
				entry.analyzedAt = nextEntries[idx]!.analyzedAt;
				nextEntries[idx] = entry;
			} else {
				nextEntries.push(entry);
			}
			changedEntries.push(entry);
		}
		if (changedEntries.length === 0) return;

		// 异步读取期间开关可能被关闭：再检查一次，未授权/关闭时绝不改动内存数据
		const route = decideAnalysisRoute(this.settings, 'auto');
		if (route === 'skip-auto-off') return;
		if (route === 'need-consent') {
			this.notifyConsentRequired();
			return;
		}

		const beforeActive = new Set(
			this.data.insightQuestions.filter(q => q.status !== 'resolved').map(q => q.id),
		);

		if (route === 'ai') {
			// 增量：只把变更的日记送去 AI，其余画像保持不变。
			// 用浅拷贝承载待分析条目，请求期间 this.data 保持不变：
			// 此时设置/确认/纠错保存的是旧条目，不会把“新内容 + 旧 analyzedAt”落盘；
			// 成功后才整体替换，失败/取消直接丢弃。
			const workingData: PluginData = { ...this.data, entries: nextEntries };
			const succeededDates = new Set<string>();
			try {
				this.data = await runAIAnalysis(
					this.settings.deepseekApiKey,
					workingData,
					changedEntries,
					(dates) => {
						const stamp = new Date().toISOString();
						for (const d of dates) succeededDates.add(d);
						for (const entry of changedEntries) {
							if (succeededDates.has(entry.date)) entry.analyzedAt = stamp;
						}
					},
					undefined,
					{ shouldSend: () => canSendAnalysis(this.settings, 'auto') },
				);
				// 未成功的条目清掉指纹，下一次扫描/文件变更会继续重试，而不是被当成“已是最新”
				for (const entry of changedEntries) {
					if (!succeededDates.has(entry.date)) entry.contentHash = undefined;
				}
			} catch (err) {
				if (err instanceof AIAnalysisCancelledError) {
					new Notice('镜像：已停止向 DeepSeek 发送分析请求（设置已关闭或授权已撤销）', 5000);
					return;
				}
				const msg = err instanceof Error ? err.message : String(err);
				console.warn('[镜像] 自动分析失败：', msg);
				return;
			}
		} else {
			this.data.entries = nextEntries;
			this.data = runFullAnalysis(this.data);
			// AI 关闭时仍用本地规则维护人物档案；只处理本次变更的日记且不联网
			applyLocalIdentityEvidence(this.data, changedEntries);
			const stamp = new Date().toISOString();
			for (const entry of changedEntries) entry.analyzedAt = stamp;
		}

		// 只对「这次真正新出现」的洞察发通知，避免同一条反复弹
		const freshInsights = this.data.insightQuestions.filter(
			q => q.status !== 'resolved' && !q.acknowledged && !beforeActive.has(q.id),
		);
		if (freshInsights.length > 0 && this.settings.notifyOnInsight) {
			new Notice(`画像发现了 ${freshInsights.length} 个新洞察`);
		}

		await this.savePluginData();
	}

	/** 串行队列：扫描、文件变更批处理、午夜自动分析不会并发改同一份数据 */
	private enqueueAnalysis(task: () => Promise<void>): Promise<void> {
		const run = this._analysisQueue.catch(() => {}).then(task);
		this._analysisQueue = run.catch(() => {});
		return run;
	}

	/** 合并同一时刻的多次扫描请求（如连续点刷新/午夜与手动同时触发），只真正扫描一次。 */
	private scanAndAnalyze(force = false, options: { origin?: AnalysisOrigin; localOnly?: boolean } = {}): Promise<boolean> {
		const origin = options.origin ?? 'manual';
		const localOnly = options.localOnly ?? false;
		return new Promise<boolean>((resolve) => {
			if (this._pendingScan) {
				this._pendingScan.force = this._pendingScan.force || force;
				if (origin === 'manual') this._pendingScan.origin = 'manual';
				this._pendingScan.localOnly = this._pendingScan.localOnly || localOnly;
				this._pendingScan.resolvers.push(resolve);
				return;
			}
			const request = {
				force,
				origin,
				localOnly,
				resolvers: [resolve] as Array<(changed: boolean) => void>,
			};
			this._pendingScan = request;
			void this.enqueueAnalysis(async () => {
				// 任务真正开始执行时才取走请求；排队期间到达的新请求仍会合并进来
				const current = this._pendingScan;
				if (!current) return;
				this._pendingScan = null;
				let changed = false;
				try {
					changed = await this.scanAndAnalyzeCore(current.force, current.origin, current.localOnly);
				} finally {
					for (const done of current.resolvers) done(changed);
				}
			}).catch((err) => {
				console.error('[镜像] 分析任务失败：', err);
			});
		});
	}

	/** 手动分析：已授权且开关开启时走 AI，否则本地；未授权时明确提示并只在本地分析 */
	private async performManualAnalysis(force: boolean, announce: boolean): Promise<void> {
		await this.waitUntilReady();
		if (!(await this.ensureDataLoaded())) {
			new Notice('镜像：数据读取失败，已跳过本次分析');
			this.refreshAllViews();
			return;
		}
		const route = decideAnalysisRoute(this.settings, 'manual');
		let localOnly = false;
		if (route === 'need-consent') {
			localOnly = true;
			new Notice('镜像：AI 增强分析已开启，但尚未授权云端发送；本次仅在本地分析，不会向 DeepSeek 发送内容。请在插件设置中开启“允许云端发送”后使用 AI。', 8000);
		}
		const changed = await this.scanAndAnalyze(force, { origin: 'manual', localOnly });
		if (!changed) this.refreshAllViews();
		if (announce) new Notice(force ? '已重新分析全部日记' : '画像已更新（仅处理有变化的日记）');
	}

	/** 手动命令 / 设置入口：扫描后给出完成提示 */
	async runAnalysis(force = false): Promise<void> {
		await this.performManualAnalysis(force, true);
	}

	async openView(viewType: string): Promise<void> {
		await this.activateView(viewType);
	}

	async openPluginSettings(): Promise<void> {
		const appWithSetting = this.app as unknown as {
			setting: { open: () => Promise<void>; openPluginById: (id: string) => void };
		};
		await appWithSetting.setting.open();
		appWithSetting.setting.openPluginById(this.manifest.id);
	}

	private async scanAndAnalyzeCore(force = false, origin: AnalysisOrigin = 'manual', localOnly = false): Promise<boolean> {
		// 数据没读到就不要开始分析，否则会拿空数据覆盖历史
		if (!(await this.ensureDataLoaded())) {
			new Notice('镜像：数据读取失败，已跳过本次分析');
			return false;
		}
		if (origin === 'auto') {
			if (!this.settings.autoAnalyze) return false;
			const preRoute = decideAnalysisRoute(this.settings, 'auto');
			if (preRoute === 'need-consent') {
				this.notifyConsentRequired();
				return false;
			}
		}
		const folderPath = normalizeDiaryFolder(this.settings.diaryFolderPath);
		let files: TFile[];

		if (folderPath) {
			const folder = this.app.vault.getAbstractFileByPath(folderPath);
			if (!folder) return false;
			files = this.app.vault.getMarkdownFiles().filter(f => isInDiaryFolder(f.path, folderPath));
		} else {
			files = this.app.vault.getMarkdownFiles();
		}

		// 只保留真正的日记文件（排除 Templates 模板、非日期命名的笔记），
		// 否则模板里的 {{date:YYYY-MM-DD}} 会被当成一篇日记塞进画像
		files = files.filter(isDiaryFile);

		// ---- 增量第一步：按内容指纹找出「新增 / 修改过」的日记 ----
		// 先在副本上构建，等确定要分析且允许发送后再替换 this.data.entries，
		// 避免失败/取消/开关关闭时留下“新指纹 + 旧 analyzedAt”的脏状态。
		const prevEntries = this.data.entries;
		const nextEntries = prevEntries.slice();
		const changedEntries: DiaryEntry[] = [];
		for (const file of files) {
			const content = await this.app.vault.read(file);
			const bodyHash = hashContent(stripFrontmatter(content));
			const idx = nextEntries.findIndex(e => e.path === file.path);

			if (idx >= 0) {
				const old = nextEntries[idx]!;
				// 指纹一致且已有分析结果 → 跳过，不重复解析
				if (!force && old.contentHash === bodyHash) continue;
				const entry = parseDiaryEntry(file, content);
				// 已分析过的保持不变，只更新正文与指纹
				entry.analyzedAt = old.analyzedAt;
				nextEntries[idx] = entry;
				changedEntries.push(entry);
			} else {
				const entry = parseDiaryEntry(file, content);
				nextEntries.push(entry);
				changedEntries.push(entry);
			}
		}

		// 清理已删除文件留下的幽灵条目
		const existingPaths = new Set(files.map(f => f.path));
		const beforeClean = nextEntries.length;
		const retainedEntries = nextEntries.filter(e => existingPaths.has(e.path));
		const removed = beforeClean - retainedEntries.length;

		// 是否还有日记没被分析过（首次安装/新增才为真）
		// 注意不能用「关系图为空」来判断：人名识别不出来时关系图会一直为空，
		// 那样每次刷新都会误判成首次构建，增量就失效了
		const neverAnalyzed = retainedEntries.some(e => !e.analyzedAt);
		// 分析口径升级（比如新增了"原因"字段）时，旧数据缺字段，需要整体重算一次
		const staleSchema = (this.data.analysisVersion ?? 0) < ANALYSIS_VERSION;
		const needInitialBuild = (neverAnalyzed || staleSchema) && retainedEntries.length > 0;

		// 没有变化、也不需要首次构建 → 什么都不做，避免无谓的 AI 调用与结果漂移
		if (changedEntries.length === 0 && removed === 0 && !needInitialBuild && !force) {
			return false;
		}

		// 异步读取期间开关/授权可能变化：执行前再算一次路由
		let route = decideAnalysisRoute(this.settings, origin);
		if (origin === 'auto') {
			if (route === 'skip-auto-off') return false;
			if (route === 'need-consent') {
				this.notifyConsentRequired();
				return false;
			}
		}
		if (localOnly || route === 'need-consent') route = 'local';
		const useAI = route === 'ai';

		// 增量：只把变更的日记送去 AI，其余沿用已有画像
		const targets = force || needInitialBuild ? retainedEntries : changedEntries;

		if (useAI) {
			// 用浅拷贝承载待分析条目，请求期间不改动 this.data；
			// 失败/取消/开关关闭时直接丢弃副本，避免脏指纹或空结果落盘。
			const workingData: PluginData = { ...this.data, entries: retainedEntries };
			// 先收集「真正分析成功」的日期，等结果返回后再统一打标记。
			// 不在回调里直接改 this.data，是因为 this.data 随后会被替换成返回值，
			// 依赖同一个对象引用很容易在后续重构中悄悄失效。
			const okDates: string[] = [];
			// 全量分析要跑一两分钟，中途不给反馈会像卡死。
			// 用任何 Notice 实例都可能被不同版本裁剪方法，这里做能力检测再调用。
			const progressNotice = targets.length > 20
				? new Notice(`镜像：正在分析 ${targets.length} 篇日记…`, 0)
				: null;
			const updateProgress = (text: string) => {
				const n = progressNotice as unknown as { setMessage?: (m: string) => void } | null;
				if (n && typeof n.setMessage === 'function') n.setMessage(text);
			};
			const closeProgress = () => {
				const n = progressNotice as unknown as { hide?: () => void } | null;
				if (n && typeof n.hide === 'function') n.hide();
			};
			try {
				this.data = await runAIAnalysis(
					this.settings.deepseekApiKey,
					workingData,
					targets,
					(dates) => { okDates.push(...dates); },
					(done, total) => updateProgress(`镜像：正在分析日记 ${done}/${total} 批…`),
					{ shouldSend: () => canSendAnalysis(this.settings, origin) },
				);
			} catch (err) {
				if (err instanceof AIAnalysisCancelledError) {
					new Notice('镜像：已停止向 DeepSeek 发送分析请求（设置已关闭或授权已撤销）', 5000);
					return false;
				}
				const msg = err instanceof Error ? err.message : String(err);
				new Notice(`镜像：${msg}`, 8000);
				// 不要保存空结果，保留已有数据
				return false;
			} finally {
				closeProgress();
			}
			const stamp = new Date().toISOString();
			const okSet = new Set(okDates);
			const targetPaths = new Set(targets.map(t => t.path));
			for (const e of this.data.entries) {
				if (okSet.has(e.date)) {
					e.analyzedAt = stamp;
				} else if (targetPaths.has(e.path)) {
					// 未成功的条目保留旧 analyzedAt，并清掉指纹，使下一次增量扫描会重试它
					e.contentHash = undefined;
				}
			}
		} else {
			this.data.entries = retainedEntries;
			// 无 AI 时用本地规则，本身是确定性的，全量重算也不会漂移
			this.data = runFullAnalysis(this.data);
			// 本地档案与离线待确认项不依赖模型/网络
			applyLocalIdentityEvidence(this.data, targets);
			const stamp = new Date().toISOString();
			for (const e of this.data.entries) e.analyzedAt = e.analyzedAt || stamp;
			// 本地规则也能满足当前口径，标记一下，否则每次刷新都会重算
			this.data.analysisVersion = ANALYSIS_VERSION;
		}

		return this.savePluginData();
	}

	private _midnightTimer: number | null = null;

	/** 本次启动是否读取数据失败（超时等），失败时禁止写入覆盖历史 */
	private _loadFailed = false;

	private notifyConsentRequired(): void {
		if (this._consentBlockedNotified) return;
		this._consentBlockedNotified = true;
		new Notice('镜像：自动分析已暂停——尚未授权将日记发送给 DeepSeek。请在插件设置中开启“允许云端发送”授权；本次未上传任何内容。', 8000);
	}

	private scheduleMidnightAnalysis(): void {
		const now = new Date();
		const midnight = new Date(now);
		midnight.setHours(24, 0, 0, 0);
		const msUntilMidnight = midnight.getTime() - now.getTime();

		const runMidnight = () => {
			void (async () => {
				await this.waitUntilReady();
				if (!(await this.ensureDataLoaded())) return;
				if (!this.settings.autoAnalyze) return;
				const route = decideAnalysisRoute(this.settings, 'auto');
				if (route === 'skip-auto-off') return;
				if (route === 'need-consent') {
					this.notifyConsentRequired();
					return;
				}
				await this.scanAndAnalyze(false, { origin: 'auto', localOnly: false });
			})().catch(() => {});
		};

		this._midnightTimer = window.setTimeout(() => {
			runMidnight();
			// 之后每24小时执行一次
			this._midnightTimer = window.setInterval(runMidnight, 24 * 60 * 60 * 1000);
		}, msUntilMidnight);
	}

	private getMainAreaMirrorLeaves(): WorkspaceLeaf[] {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((leaf) => {
			try {
				if (MIRROR_VIEW_TYPES.includes(leaf.getViewState().type)) leaves.push(leaf);
			} catch {
				// 布局过渡中的叶节点没有可用状态时跳过
			}
		});
		return leaves;
	}

	/**
	 * 打开 / 激活镜像视图：
	 * - 主编辑区已有同类型镜像标签 → 直接切回它；
	 * - 主编辑区已有其他镜像标签 → 在同一标签内切换视图（关系图等内部导航不再堆标签）；
	 * - 主编辑区没有镜像标签 → 用原生 `getLeaf('tab')` 新建主区标签，不覆盖当前日记；
	 * - 不关闭 / 不移动用户放在侧栏的镜像叶节点，也不强关当前日记和侧栏。
	 */
	private async activateView(viewType: string): Promise<WorkspaceLeaf | null> {
		const { workspace } = this.app;
		const mainLeaves = this.getMainAreaMirrorLeaves();
		const sameType = mainLeaves.find((leaf) => leaf.getViewState().type === viewType);
		if (sameType) {
			await workspace.revealLeaf(sameType);
			return sameType;
		}
		if (mainLeaves.length > 0) {
			const recent = workspace.getMostRecentLeaf(workspace.rootSplit);
			const target = recent && mainLeaves.includes(recent) ? recent : mainLeaves[0]!;
			await target.setViewState({ type: viewType, active: true });
			await workspace.revealLeaf(target);
			return target;
		}

		// 旧实现优先 getRightLeaf(true) 会落到右侧栏；改为在 Obsidian 主编辑区新建原生标签。
		// 避免 getLeaf(false) 兜底：它可能复用当前日记叶节点并把日记覆盖掉。
		let leaf: WorkspaceLeaf | null = null;
		try {
			leaf = workspace.getLeaf('tab');
		} catch {
			leaf = null;
		}
		if (!leaf) {
			try {
				leaf = workspace.getLeaf(true);
			} catch {
				leaf = null;
			}
		}
		if (!leaf) {
			new Notice('无法打开镜像标签：当前布局没有可用的主编辑区位置');
			return null;
		}

		await leaf.setViewState({ type: viewType, active: true });
		await workspace.revealLeaf(leaf);
		return leaf;
	}

	private refreshAllViews(themeChanged = false): void {
		for (const viewType of MIRROR_VIEW_TYPES) {
			const leaves = this.app.workspace.getLeavesOfType(viewType);
			for (const leaf of leaves) {
				const view = leaf.view as { updateData?: (data: PluginData) => void; refreshTheme?: () => void } | null;
				if (themeChanged && view?.refreshTheme) {
					view.refreshTheme();
					continue;
				}
				if (view?.updateData) {
					view.updateData(this.data);
				}
			}
		}
	}
}

// ---- 纠正弹窗 ----

class CorrectionModal extends Modal {
	private onSubmit: (correction: string) => void;

	constructor(app: App, onSubmit: (correction: string) => void) {
		super(app);
		this.onSubmit = onSubmit;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('mirror-scope');
		const t = getTheme();

		contentEl.createEl('h3', { text: '纠正画像推断' });
		contentEl.createEl('p', {
			text: '请告诉画像，你真实的感受或情况是怎样的？',
			cls: 'setting-item-description',
		});

		const textarea = contentEl.createEl('textarea');
		textarea.style.cssText = `width:100%;height:100px;padding:10px;border-radius:6px;border:1px solid ${t.border};background:${t.bgTertiary};color:${t.textPrimary};font-size:13px;resize:vertical;margin-bottom:12px;`;
		textarea.setAttribute('placeholder', '那是怎样的？');

		const btnRow = contentEl.createDiv();
		btnRow.style.cssText = `display:flex;justify-content:flex-end;gap:8px;`;

		const cancelBtn = btnRow.createEl('button', { text: '取消' });
		cancelBtn.onclick = () => this.close();

		const submitBtn = btnRow.createEl('button', { text: '提交纠正' });
		submitBtn.style.cssText = `background:${t.pine};color:${t.onAccent};border:none;padding:6px 14px;border-radius:6px;cursor:pointer;font-weight:600;`;
		submitBtn.onclick = () => {
			const val = textarea.value.trim();
			if (val) {
				this.onSubmit(val);
				this.close();
			}
		};
	}

	onClose() {
		this.contentEl.empty();
	}
}
