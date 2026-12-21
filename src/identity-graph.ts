// ============================================================
// 镜像 · 日记画像系统 — 关系图人物节点模型（按稳定 person ID）
// ------------------------------------------------------------
// 关系图不再按显示名聚合：
//   - 一个节点 = 一个稳定 LocalPerson.id；同名不同 ID 各自成节点；
//   - 事件/统计只归属该 ID，确认别名归一到所属人物节点；
//   - 旧 relationshipMap profile 只在能唯一对应到一个身份时补充展示，
//     同名/别名多义时不强配、不重复展示；
//   - 纯数据视图模型，不读写文件、不联网。
// ============================================================

import type {
	DiaryEntry,
	EmotionCategory,
	FrequencyRecord,
	LocalPerson,
	PersonProfile,
	PluginData,
} from './types';
import { EMOTION_LABELS } from './types';
import {
	ensureIdentity,
	identityPersonLabel,
	isPronounName,
} from './identity';
import {
	getDisplayablePeopleMap,
	normalizePersonName,
} from './people';

export interface PersonGraphMention {
	date: string;
	context: string;
	emotionAtTime: EmotionCategory;
	source: 'identity' | 'legacy';
	summary?: string;
}

export interface PersonGraphNode {
	personId: string;
	name: string;
	/** 唯一显示标签：同名人物带（1）（2）区分 */
	label: string;
	/** 节点圆点里的短标签：同名时带序号，避免截断丢序号 */
	nodeText: string;
	/** 已确认的额外称呼（不含代词、不含与姓名相同的别名） */
	aliases: string[];
	mentions: PersonGraphMention[];
	totalMentions: number;
	weeklyFrequency: FrequencyRecord[];
	emotionalTone: EmotionCategory;
	emotionalDistance: number;
	firstMention: string;
	lastMention: string;
	sameNameDuplicate: boolean;
	duplicateIndex: number;
	duplicateCount: number;
}

interface MutableNode {
	person: LocalPerson;
	profile: PersonProfile | undefined;
	mentions: PersonGraphMention[];
	attrs: string[];
	legacyAttributed: boolean;
	legacyFallbackTotal: number;
}

const EMOTION_CATEGORIES = new Set<string>(Object.keys(EMOTION_LABELS));

function dayOf(date?: unknown): string {
	return (typeof date === 'string' ? date : '').slice(0, 10);
}

function isEmotionCategory(value: unknown): value is EmotionCategory {
	return typeof value === 'string' && EMOTION_CATEGORIES.has(value);
}

function weekLabelOf(dateStr: string): string {
	const d = new Date(dateStr);
	if (isNaN(d.getTime())) return '1970-W01';
	const startOfYear = new Date(d.getFullYear(), 0, 1);
	const weekNum = Math.ceil(
		((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7,
	);
	return `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

function toneFromEntry(entry: DiaryEntry | undefined): EmotionCategory | null {
	if (!entry || !Array.isArray(entry.emotionWords) || entry.emotionWords.length === 0) return null;
	const sorted = [...entry.emotionWords].sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
	const top = sorted[0];
	return top && isEmotionCategory(top.category) ? top.category : null;
}

function clampDistance(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5;
}

function compactDuplicateLabel(name: string, index: number): string {
	return name.length > 2 ? `${name.slice(0, 2)}${index}` : `${name}${index}`;
}

function addMention(node: MutableNode, mention: PersonGraphMention): void {
	const date = dayOf(mention.date);
	if (!date || !mention.context) return;
	if (mention.source === 'legacy') {
		// 旧 profile 按天一条；若该 ID 当天已有身份事件，不能把旧提及当第二条重复统计或串入
		if (node.mentions.some((m) => dayOf(m.date) === date)) return;
	} else if (node.mentions.some((m) => dayOf(m.date) === date && m.context === mention.context)) {
		return;
	}
	node.mentions.push({ ...mention, date });
}

/**
 * 构建关系图节点列表：每个稳定人物 ID 一个节点，统计/时间线/别名均只取该 ID。
 */
export function buildPersonGraphNodes(data: PluginData): PersonGraphNode[] {
	const state = ensureIdentity(data);
	const people = Object.values(state.people);
	if (people.length === 0) return [];

	const legacyMap = getDisplayablePeopleMap(data);
	const entryByPath = new Map<string, DiaryEntry>();
	for (const entry of data.entries || []) {
		if (entry && entry.path) entryByPath.set(entry.path, entry);
	}

	// 同名分组：与 identityPersonLabel 使用同一排序，保证节点短标签与详情标签序号一致
	const nameGroups = new Map<string, LocalPerson[]>();
	for (const person of people) {
		const key = normalizePersonName(person.name);
		const group = nameGroups.get(key);
		if (group) group.push(person);
		else nameGroups.set(key, [person]);
	}
	const duplicateInfo = new Map<string, { index: number; count: number }>();
	for (const group of nameGroups.values()) {
		group.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
		group.forEach((person, index) => {
			duplicateInfo.set(person.id, { index: index + 1, count: group.length });
		});
	}

	const nodesById = new Map<string, MutableNode>();
	const surfaceOwners = new Map<string, Set<string>>();
	const profileKeyOwners = new Map<string, Set<string>>();

	const addOwner = (map: Map<string, Set<string>>, key: string, id: string): void => {
		if (!key) return;
		const owners = map.get(key);
		if (owners) owners.add(id);
		else map.set(key, new Set([id]));
	};

	for (const person of people) {
		const profile = person.profileKey ? legacyMap[person.profileKey] : undefined;
		const node: MutableNode = {
			person,
			profile,
			mentions: [],
			attrs: [],
			legacyAttributed: false,
			legacyFallbackTotal: 0,
		};
		const canonicalKey = normalizePersonName(person.name);
		addOwner(surfaceOwners, canonicalKey, person.id);
		if (person.profileKey) addOwner(profileKeyOwners, normalizePersonName(person.profileKey), person.id);

		const aliasSet = new Set<string>();
		for (const alias of person.aliases || []) {
			const aliasName = normalizePersonName(alias.name);
			if (!aliasName || isPronounName(aliasName)) continue;
			addOwner(surfaceOwners, aliasName, person.id);
			if (aliasName !== canonicalKey) aliasSet.add(aliasName);
		}
		node.attrs = [...aliasSet].sort((a, b) => a.localeCompare(b, 'zh'));

		const fallbackTone: EmotionCategory = isEmotionCategory(profile?.emotionalTone) ? profile.emotionalTone : 'calm';
		for (const event of person.events || []) {
			const date = dayOf(event.date);
			const context = event.evidence;
			if (!date || !context) continue;
			const entry = entryByPath.get(event.entryPath);
			const tone = toneFromEntry(entry) || fallbackTone;
			addMention(node, {
				date,
				context,
				emotionAtTime: tone,
				source: 'identity',
				summary: event.summary,
			});
		}
		nodesById.set(person.id, node);
	}

	// 旧 relationshipMap profile 归属：只接受能唯一对应到一个稳定 ID 的 profile
	for (const [key, profile] of Object.entries(legacyMap)) {
		const profileName = normalizePersonName(profile?.name || key);
		if (!profileName) continue;
		const candidateIds = new Set<string>();
		for (const id of (surfaceOwners.get(profileName) || [])) candidateIds.add(id);
		for (const id of (profileKeyOwners.get(normalizePersonName(key)) || [])) candidateIds.add(id);
		if (candidateIds.size !== 1) continue; // 同名/别名歧义：无依据不强配，也不另起重复节点
		const ownerId = [...candidateIds][0]!;
		const owner = nodesById.get(ownerId);
		if (!owner) continue;
		owner.legacyAttributed = true;
		const total = Number(profile?.totalMentions);
		if (Number.isFinite(total) && total > owner.legacyFallbackTotal) owner.legacyFallbackTotal = total;
		const fallbackTone: EmotionCategory = isEmotionCategory(profile?.emotionalTone) ? profile.emotionalTone : 'calm';
		const profileMentions = Array.isArray(profile?.mentions) ? profile.mentions : [];
		for (const pm of profileMentions) {
			if (!pm || typeof pm !== 'object') continue;
			const date = dayOf(pm.date);
			const context = typeof pm.context === 'string' ? pm.context.trim() : '';
			if (!date || !context) continue;
			addMention(owner, {
				date,
				context,
				emotionAtTime: isEmotionCategory(pm.emotionAtTime) ? pm.emotionAtTime : fallbackTone,
				source: 'legacy',
			});
		}
	}

	const result: PersonGraphNode[] = [];
	for (const [personId, node] of nodesById) {
		const { person, profile } = node;
		node.mentions.sort((a, b) => a.date.localeCompare(b.date) || a.context.localeCompare(b.context));
		const hasIdentityMention = node.mentions.some((m) => m.source === 'identity');
		const totalMentions = hasIdentityMention
			? node.mentions.length
			: Math.max(node.mentions.length, node.legacyAttributed ? node.legacyFallbackTotal : 0);

		const weekMap = new Map<string, number>();
		const dates = new Set<string>();
		for (const mention of node.mentions) {
			if (dates.has(mention.date)) continue;
			dates.add(mention.date);
			const week = weekLabelOf(mention.date);
			weekMap.set(week, (weekMap.get(week) || 0) + 1);
		}
		let weeklyFrequency: FrequencyRecord[] = [...weekMap.entries()]
			.map(([week, count]) => ({ week, count }))
			.sort((a, b) => a.week.localeCompare(b.week));
		if (weeklyFrequency.length === 0 && Array.isArray(profile?.weeklyFrequency)) {
			weeklyFrequency = profile.weeklyFrequency.map((w) => ({ ...w }));
		}

		const sortedDates = [...dates].sort();
		const firstMention = sortedDates[0] || profile?.firstMention || '';
		const lastMention = sortedDates[sortedDates.length - 1] || profile?.lastMention || '';
		const latestMention = node.mentions[node.mentions.length - 1];
		const emotionalTone: EmotionCategory = latestMention && isEmotionCategory(latestMention.emotionAtTime)
			? latestMention.emotionAtTime
			: isEmotionCategory(profile?.emotionalTone)
				? profile.emotionalTone
				: 'calm';
		const dup = duplicateInfo.get(personId) || { index: 1, count: 1 };
		const sameNameDuplicate = dup.count > 1;
		const label = identityPersonLabel(state, personId) || person.name;
		const nodeText = sameNameDuplicate ? compactDuplicateLabel(person.name, dup.index) : person.name.slice(0, 3);

		result.push({
			personId,
			name: person.name,
			label,
			nodeText,
			aliases: node.attrs,
			mentions: node.mentions,
			totalMentions,
			weeklyFrequency,
			emotionalTone,
			emotionalDistance: clampDistance(profile?.emotionalDistance),
			firstMention,
			lastMention,
			sameNameDuplicate,
			duplicateIndex: dup.index,
			duplicateCount: dup.count,
		});
	}

	return result.sort((a, b) => a.label.localeCompare(b.label, 'zh') || a.personId.localeCompare(b.personId));
}

export function findPersonGraphNode(data: PluginData, personId: string): PersonGraphNode | null {
	if (!personId) return null;
	return buildPersonGraphNodes(data).find((node) => node.personId === personId) || null;
}

/** 兼容按姓名/别名打开：同名多人时返回按标签排序的多个节点，由调用方决定 */
export function findPersonGraphNodesByName(data: PluginData, rawName: string): PersonGraphNode[] {
	const raw = (rawName || '').trim();
	if (!raw) return [];
	const normalized = normalizePersonName(raw);
	const nodes = buildPersonGraphNodes(data);
	const byLabel = nodes.filter((node) => node.label === raw);
	if (byLabel.length > 0) return byLabel;
	return nodes.filter((node) =>
		normalizePersonName(node.name) === normalized
		|| node.aliases.some((alias) => normalizePersonName(alias) === normalized));
}
