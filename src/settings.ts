// 镜像 · 日记画像系统 — 设置面板

import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type MirrorPlugin from './main';
import { DASHBOARD_VIEW_TYPE } from './views/dashboard';
import { RELATION_VIEW_TYPE } from './views/relationship-graph';
import { TIMELINE_VIEW_TYPE } from './views/emotional-timeline';
import { CHAT_VIEW_TYPE } from './views/insight-chat';
import { DISCIPLINE_VIEW_TYPE } from './views/discipline-board';
import { CORRECTION_VIEW_TYPE } from './views/correction-log';

export interface MirrorPluginSettings {
	diaryFolderPath: string;
	autoAnalyze: boolean;
	notifyOnInsight: boolean;
	deepseekApiKey: string;
	aiEnhancedAnalysis: boolean;
	/** 用户明确授权后才允许把分析内容发送给 DeepSeek；旧版遗留的开关和 Key 不算授权 */
	deepseekConsent: boolean;
}

export const DEFAULT_SETTINGS: MirrorPluginSettings = {
	diaryFolderPath: '',
	autoAnalyze: false,
	notifyOnInsight: true,
	deepseekApiKey: '',
	aiEnhancedAnalysis: false,
	deepseekConsent: false,
};

export const SETTING_KEYS = [
	'diaryFolderPath',
	'autoAnalyze',
	'notifyOnInsight',
	'deepseekApiKey',
	'aiEnhancedAnalysis',
	'deepseekConsent',
] as const;

/** 只从 data.json 顶层提取配置字段，绝不把 entries/画像等业务字段混入 settings */
export function pickSettings(raw: unknown): MirrorPluginSettings {
	const src = raw && typeof raw === 'object' && !Array.isArray(raw)
		? raw as Record<string, unknown>
		: {};
	return {
		diaryFolderPath: typeof src.diaryFolderPath === 'string' ? src.diaryFolderPath : DEFAULT_SETTINGS.diaryFolderPath,
		autoAnalyze: typeof src.autoAnalyze === 'boolean' ? src.autoAnalyze : DEFAULT_SETTINGS.autoAnalyze,
		notifyOnInsight: typeof src.notifyOnInsight === 'boolean' ? src.notifyOnInsight : DEFAULT_SETTINGS.notifyOnInsight,
		deepseekApiKey: typeof src.deepseekApiKey === 'string' ? src.deepseekApiKey : DEFAULT_SETTINGS.deepseekApiKey,
		aiEnhancedAnalysis: typeof src.aiEnhancedAnalysis === 'boolean' ? src.aiEnhancedAnalysis : DEFAULT_SETTINGS.aiEnhancedAnalysis,
		deepseekConsent: typeof src.deepseekConsent === 'boolean' ? src.deepseekConsent : DEFAULT_SETTINGS.deepseekConsent,
	};
}

export type AnalysisOrigin = 'auto' | 'manual';
export type AnalysisRoute = 'ai' | 'local' | 'need-consent' | 'skip-auto-off';

/** 统一的开关/授权判定：自动触发还要求 autoAnalyze 开启 */
export function decideAnalysisRoute(settings: MirrorPluginSettings, origin: AnalysisOrigin): AnalysisRoute {
	if (origin === 'auto' && !settings.autoAnalyze) return 'skip-auto-off';
	const hasKey = typeof settings.deepseekApiKey === 'string' && settings.deepseekApiKey.trim().length > 0;
	if (!settings.aiEnhancedAnalysis || !hasKey) return 'local';
	if (!settings.deepseekConsent) return 'need-consent';
	return 'ai';
}

export function canSendAnalysis(settings: MirrorPluginSettings, origin: AnalysisOrigin): boolean {
	if (origin === 'auto' && !settings.autoAnalyze) return false;
	return decideAnalysisRoute(settings, origin) === 'ai';
}

const DEEPSEEK_ANALYSIS_REVEAL =
	'接收范围：仅发送日记日期与去除 frontmatter 后的正文前 800 字/篇（压缩换行），不发送人物档案、纠正记录、画像摘要或对话历史；' +
	'单次请求最多 15 篇、正文合计最多 12000 字，超过会分批发送（https://api.deepseek.com，模型 deepseek-flash）。';
const DEEPSEEK_ANALYSIS_TRIGGERS =
	'触发条件：开启“自动分析”后，日记文件新增/修改（约 0.5 秒防抖）与每日 00:00 自动触发；也可手动点击分析；首次建立画像或分析口径升级时会在触发扫描时重算并发送。' +
	'每次自动任务执行前和每批请求发送前都会重新检查当前开关与授权。';
const DEEPSEEK_ANALYSIS_OFF =
	'关闭方式：关闭“AI 增强分析”后不再发送任何分析请求（手动分析仅在本地运行）；关闭“自动分析”后不再自动触发；撤销“允许云端发送”或清空 API Key 也会停止发送。';

export class MirrorSettingTab extends PluginSettingTab {
	plugin: MirrorPlugin;

	constructor(app: App, plugin: MirrorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName('镜像 · 日记画像系统').setHeading();

		new Setting(containerEl)
			.setName('日记文件夹路径')
			.setDesc('指定存放日记的文件夹路径，留空则扫描整个 vault 中符合日期命名的 Markdown 文件')
			.addText(text => text
				.setPlaceholder('例如: 日记（留空扫描全部）')
				.setValue(this.plugin.settings.diaryFolderPath)
				.onChange(async (value) => {
					await this.plugin.setSettings({ diaryFolderPath: value });
				}));

		new Setting(containerEl)
			.setName('启用自动分析')
			.setDesc('开启后，日记文件新增/修改（约 0.5 秒防抖）及每日 00:00 会自动检查并分析。只有同时开启“AI 增强分析”并完成“允许云端发送”授权时，自动分析才会把日记发送给 DeepSeek；关闭后不会自动触发，手动分析仍可使用。')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.autoAnalyze)
				.onChange(async (value) => {
					await this.plugin.setSettings({ autoAnalyze: value });
				}));

		new Setting(containerEl)
			.setName('发现洞察时通知')
			.setDesc('当画像发现新的模式时弹窗通知')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.notifyOnInsight)
				.onChange(async (value) => {
					await this.plugin.setSettings({ notifyOnInsight: value });
				}));

		new Setting(containerEl).setName('DeepSeek AI 配置').setHeading();

		const keySetting = new Setting(containerEl)
			.setName('DeepSeek API Key')
			.setDesc('在 https://platform.deepseek.com 获取，以明文保存在本插件的 data.json 中（随 vault 同步或备份时可能一并复制，请勿分享该文件）。仅填写 Key 不会发送任何内容，也不算授权。点右侧按钮显示/隐藏；清空此栏即可停止所有 DeepSeek 请求。')
			.addText(text => {
				text.setPlaceholder('sk-...')
					.setValue(this.plugin.settings.deepseekApiKey)
					.onChange(async (value) => {
						await this.plugin.setSettings({ deepseekApiKey: value.trim() });
					});
				text.inputEl.type = 'password';
				text.inputEl.setAttribute('autocomplete', 'off');
				text.inputEl.setAttribute('spellcheck', 'false');
			});
		keySetting.addExtraButton(button => {
			button
				.setIcon('eye')
				.setTooltip('显示 / 隐藏 API Key')
				.onClick(() => {
					const input = keySetting.controlEl.querySelector('input');
					if (!input) return;
					const showing = input.type === 'text';
					input.type = showing ? 'password' : 'text';
					button.setIcon(showing ? 'eye' : 'eye-off');
				});
		});

		new Setting(containerEl)
			.setName('允许云端发送（授权给 DeepSeek）')
			.setDesc(
				'只有你手动开启此项，才表示同意把日记发送给 DeepSeek（旧版遗留的开关或已填写的 Key 不会自动视为同意）。' +
				DEEPSEEK_ANALYSIS_REVEAL +
				DEEPSEEK_ANALYSIS_TRIGGERS +
				DEEPSEEK_ANALYSIS_OFF +
				'“与画像对话”需在对话页手动点击发送，不受此开关控制。',
			)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.deepseekConsent)
				.onChange(async (value) => {
					await this.plugin.setSettings({ deepseekConsent: value });
					if (value) {
						new Notice('镜像：已授权将日记正文前 800 字/篇发送给 DeepSeek（模型 deepseek-flash）。关闭此开关或“AI 增强分析”可停止发送。', 6000);
					} else {
						new Notice('镜像：已撤销云端发送授权；后续分析只会在本地运行。', 6000);
					}
				}));

		new Setting(containerEl)
			.setName('AI 增强分析')
			.setDesc(
				'使用 DeepSeek 优化画像内容（关系洞察、情绪笔记、主动提问），准确性更高但会消耗 API 额度。' +
				'仅开启此开关或填写 Key 不算授权，必须同时开启上面的“允许云端发送”；旧版本遗留的开启状态或已填写的 Key 也不会自动视为同意。关闭后不会发送任何分析请求。' +
				DEEPSEEK_ANALYSIS_REVEAL +
				DEEPSEEK_ANALYSIS_TRIGGERS +
				DEEPSEEK_ANALYSIS_OFF,
			)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.aiEnhancedAnalysis)
				.onChange(async (value) => {
					const ok = await this.plugin.setSettings({ aiEnhancedAnalysis: value });
					if (value && ok && !this.plugin.settings.deepseekConsent) {
						new Notice('镜像：已开启 AI 增强分析，但尚未授权云端发送；在开启“允许云端发送”前不会向 DeepSeek 发送日记。', 8000);
					}
				}));

		if (this.plugin.settings.aiEnhancedAnalysis && !this.plugin.settings.deepseekConsent) {
			const warn = containerEl.createEl('p', { cls: 'setting-item-description' });
			warn.setText('当前状态：AI 增强分析已开启，但尚未授权云端发送——自动与手动分析都只会在本地运行，不会向 DeepSeek 发送日记。请开启上方“允许云端发送”完成授权。');
		}

		new Setting(containerEl).setName('分析与面板').setHeading();

		new Setting(containerEl)
			.setName('立即分析日记')
			.setDesc('手动增量分析有变化的日记；没有变化的日记不会重算。已开启 AI 增强并完成云端授权时，会把变化日记的正文前 800 字分批发送给 DeepSeek 并消耗额度；否则只在本地分析、不联网。')
			.addButton(button => button
				.setButtonText('开始分析')
				.setCta()
				.onClick(async () => {
					await this.plugin.runAnalysis(false);
				}));

		new Setting(containerEl)
			.setName('重新分析全部日记')
			.setDesc('手动重算所有画像。已开启 AI 增强并完成云端授权时，会把全部日记的正文前 800 字分批发送给 DeepSeek 并消耗额度；否则只在本地分析、不联网。')
			.addButton(button => button
				.setButtonText('重新分析全部')
				.onClick(async () => {
					await this.plugin.runAnalysis(true);
				}));

		new Setting(containerEl)
			.setName('人物、情绪与时间线')
			.setDesc('首页默认只展示一条有依据的回顾，这些面板按需打开')
			.addButton(button => button
				.setButtonText('关系网络')
				.onClick(() => { void this.plugin.openView(RELATION_VIEW_TYPE); }))
			.addButton(button => button
				.setButtonText('情绪时间线')
				.onClick(() => { void this.plugin.openView(TIMELINE_VIEW_TYPE); }))
			.addButton(button => button
				.setButtonText('自我规训看板')
				.onClick(() => { void this.plugin.openView(DISCIPLINE_VIEW_TYPE); }));

		new Setting(containerEl)
			.setName('对话与记录')
			.setDesc('与画像对话、查看纠正记录或回到画像总览')
			.addButton(button => button
				.setButtonText('与画像对话')
				.onClick(() => { void this.plugin.openView(CHAT_VIEW_TYPE); }))
			.addButton(button => button
				.setButtonText('纠正记录')
				.onClick(() => { void this.plugin.openView(CORRECTION_VIEW_TYPE); }))
			.addButton(button => button
				.setButtonText('画像总览')
				.onClick(() => { void this.plugin.openView(DASHBOARD_VIEW_TYPE); }));
	}
}
