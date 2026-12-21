// ============================================================
// 镜像 · 日记画像系统 — 数据存储
// ============================================================

import type { PluginData, PortraitSnapshot, CorrectionRecord } from './types';
import { sanitizePluginState, createEmptyIdentityState } from './identity';
import { pickSettings, type MirrorPluginSettings } from './settings';

export const DEFAULT_DATA: PluginData = {
	entries: [],
	relationshipMap: { people: {}, lastUpdated: '' },
	emotionalTimeline: { entries: [], milestones: [], turningPoints: [] },
	patterns: [],
	selfDisciplineItems: [],
	insightQuestions: [],
	corrections: [],
	milestones: [],
	turningPoints: [],
	snapshots: [],
	lastAnalyzedPath: '',
	identity: createEmptyIdentityState(),
};

const DATA_KEYS = [
	'entries',
	'relationshipMap',
	'emotionalTimeline',
	'patterns',
	'selfDisciplineItems',
	'insightQuestions',
	'corrections',
	'milestones',
	'turningPoints',
	'snapshots',
	'lastAnalyzedPath',
	'analysisVersion',
	'identity',
] as const;

function createDefaultData(): PluginData {
	return JSON.parse(JSON.stringify(DEFAULT_DATA)) as PluginData;
}

/**
 * 解析单份 data.json（兼容旧的扁平结构）：配置字段只取 SETTING_KEYS，
 * 业务数据只取 DATA_KEYS，互不混入。缺失/损坏字段回退默认值，其余画像与人工确认原样保留。
 */
export function parseStoredState(raw: unknown): { settings: MirrorPluginSettings; data: PluginData } {
	const src = raw && typeof raw === 'object' && !Array.isArray(raw)
		? raw as Record<string, unknown>
		: {};
	const data = createDefaultData();
	const arrayKeys = [
		'entries',
		'patterns',
		'selfDisciplineItems',
		'insightQuestions',
		'corrections',
		'milestones',
		'turningPoints',
		'snapshots',
	] as const;
	for (const key of arrayKeys) {
		if (Array.isArray(src[key])) {
			(data as unknown as Record<string, unknown>)[key] = src[key];
		}
	}

	const relationRaw = src.relationshipMap;
	if (relationRaw && typeof relationRaw === 'object' && !Array.isArray(relationRaw)) {
		const relation = relationRaw as Record<string, unknown>;
		data.relationshipMap = {
			people: relation.people && typeof relation.people === 'object' && !Array.isArray(relation.people)
				? relation.people as PluginData['relationshipMap']['people']
				: {},
			lastUpdated: typeof relation.lastUpdated === 'string' ? relation.lastUpdated : '',
		};
	}

	const timelineRaw = src.emotionalTimeline;
	if (timelineRaw && typeof timelineRaw === 'object' && !Array.isArray(timelineRaw)) {
		const timeline = timelineRaw as Record<string, unknown>;
		data.emotionalTimeline = {
			entries: Array.isArray(timeline.entries) ? timeline.entries as PluginData['emotionalTimeline']['entries'] : [],
			milestones: Array.isArray(timeline.milestones) ? timeline.milestones as PluginData['emotionalTimeline']['milestones'] : [],
			turningPoints: Array.isArray(timeline.turningPoints) ? timeline.turningPoints as PluginData['emotionalTimeline']['turningPoints'] : [],
		};
	}

	if (typeof src.lastAnalyzedPath === 'string') data.lastAnalyzedPath = src.lastAnalyzedPath;
	if (typeof src.analysisVersion === 'number' && Number.isFinite(src.analysisVersion)) {
		data.analysisVersion = src.analysisVersion;
	}
	if (src.identity && typeof src.identity === 'object' && !Array.isArray(src.identity)) {
		data.identity = src.identity as PluginData['identity'];
	}

	return {
		settings: pickSettings(src),
		data: sanitizePluginState(data),
	};
}

/** 写入单份 data.json：只写业务字段 + 显式配置字段，settings 永不携带启动时的画像快照 */
export function serializeStoredState(data: PluginData, settings: MirrorPluginSettings): Record<string, unknown> {
	const payload: Record<string, unknown> = {};
	for (const key of DATA_KEYS) {
		const value = data[key];
		if (value !== undefined) payload[key] = value;
	}
	Object.assign(payload, pickSettings(settings));
	return payload;
}

function cloneSnapshotValue<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

export function recordPortraitSnapshot(data: PluginData): void {
	// 创建快照（每5次分析保存一次，取模比对）
	const snapshotCount = data.snapshots.length;
	if (snapshotCount === 0 || data.entries.length % 5 === 0) {
		const snapshot: PortraitSnapshot = {
			timestamp: new Date().toISOString(),
			relationshipMap: cloneSnapshotValue(data.relationshipMap),
			emotionalTimeline: cloneSnapshotValue(data.emotionalTimeline),
			patterns: cloneSnapshotValue(data.patterns),
			selfDisciplineItems: cloneSnapshotValue(data.selfDisciplineItems),
			insightQuestions: cloneSnapshotValue(data.insightQuestions),
		};
		data.snapshots.push(snapshot);

		// 保留最近20个快照
		if (data.snapshots.length > 20) {
			data.snapshots = data.snapshots.slice(-20);
		}
	}
}

export function addCorrection(
	data: PluginData,
	original: string,
	correction: string,
	dimension: string,
): PluginData {
	const record: CorrectionRecord = {
		id: `corr-${Date.now()}`,
		originalInference: original,
		userCorrection: correction,
		timestamp: new Date().toISOString(),
		dimension,
	};
	data.corrections.push(record);

	// 保留最近100条纠正记录
	if (data.corrections.length > 100) {
		data.corrections = data.corrections.slice(-100);
	}

	return data;
}
