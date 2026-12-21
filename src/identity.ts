// ============================================================
// 镜像 · 日记画像系统 — 本地人物身份与跨篇消歧
// ------------------------------------------------------------
// 约定：
//   - 模型只提取单篇日记里的现实互动、篇内指代、身份线索与原文证据；
//   - 跨篇候选召回、匹配判定、人物 ID、确认别名与事件历史全部在本地完成；
//   - 未确认的推断不进入后续匹配依据；同名 / 多人代词 / 线索冲突不强并；
//   - 代词永远不写入确认别名；人工确认、改选、暂不确定优先并持久化；
//   - 不发起网络请求，不依赖向量库或外部模型；AI 关闭时本地档案仍可读写。
// ============================================================

import type {
	DiaryEntry,
	EntryPersonExtraction,
	ExtractedPersonMention,
	ExtractedReference,
	FrequencyRecord,
	IdentityCandidate,
	IdentityCaseStatus,
	IdentityClues,
	IdentityDecision,
	IdentityEvent,
	IdentityMentionKind,
	IdentityResolution,
	IdentityState,
	LocalPerson,
	PendingIdentityCase,
	PersonProfile,
	PluginData,
} from './types';
import {
	extractInteractionNames,
	findMentionContext,
	hasInteractionEvidence,
	isKinshipName,
	isLikelyPersonName,
	normalizePersonName,
	sanitizePeopleMap,
	sanitizePluginData,
} from './people';

export const IDENTITY_VERSION = 1;

const MAX_MENTIONS_PER_ENTRY = 24;
const MAX_EVENTS_PER_PERSON = 300;
const MAX_ALIASES_PER_PERSON = 40;
const MAX_CASES_TOTAL = 2000;

// ---- 基础工具 ----

function dayOf(date?: unknown): string {
	return (typeof date === 'string' ? date : '').slice(0, 10);
}

function cleanText(value: unknown, maxLength: number): string {
	if (typeof value !== 'string') return '';
	return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeKey(value: string): string {
	return value.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stableHash(seed: string): string {
	let hash = 5381;
	for (let i = 0; i < seed.length; i += 1) {
		hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
	}
	return (hash >>> 0).toString(36);
}

function uniqueId(prefix: string, seed: string, existing: Set<string>): string {
	const base = `${prefix}-${stableHash(seed)}`;
	if (!existing.has(base)) return base;
	let n = 2;
	while (existing.has(`${base}-${n}`)) n += 1;
	return `${base}-${n}`;
}

function entryHashOf(entry: DiaryEntry): string {
	if (entry.contentHash) return entry.contentHash;
	return `h-${stableHash(entry.content || '')}`;
}

function makeLookup(words: Iterable<string>): Record<string, true> {
	const out: Record<string, true> = {};
	for (const word of words) out[word] = true;
	return out;
}

// ---- 代词与称呼形态 ----

const PRONOUN_SURFACES = makeLookup([
	'我', '你', '您', '他', '她', '它', '咱', '俺', '我们', '你们', '他们', '她们', '它们',
	'咱们', '自己', '对方', '这人', '那人', '这个人', '那个人', '大家', '别人', '有人', '某人',
	'ta', 'they', 'he', 'she', 'him', 'her', 'them', 'his', 'their',
]);

/** 代词只用于篇内指代，永远不能成为人物名或永久别名 */
export function isPronounName(raw: string): boolean {
	const name = normalizePersonName(raw).toLowerCase();
	if (!name) return false;
	return PRONOUN_SURFACES[name] === true;
}

function isAliasEligible(raw: string): boolean {
	const name = normalizePersonName(raw);
	if (!name || isPronounName(name)) return false;
	if (!isLikelyPersonName(name)) return false;
	if (name.length < 2 && !isKinshipName(name)) return false;
	return true;
}

// ---- 原文证据校验 ----

/** 返回日记原文里真实存在的那段文字；改写/编造的证据返回 null */
export function findVerbatimQuote(content: string, rawQuote: unknown): string | null {
	const quote = typeof rawQuote === 'string' ? rawQuote.trim() : '';
	if (!quote || quote.length > 400 || !content) return null;
	if (content.includes(quote)) return quote;
	const parts = quote.split(/\s+/).filter(Boolean);
	if (parts.length <= 1) return null;
	const re = new RegExp(parts.map(escapeRegExp).join('\\s+'));
	const match = re.exec(content);
	return match ? match[0] : null;
}

function isEvidenceInEntry(entry: DiaryEntry, evidence: string): boolean {
	if (!evidence) return false;
	return findVerbatimQuote(entry.content || '', evidence) !== null;
}

// ---- 线索清洗与比较 ----

function normalizeGender(raw: unknown): 'male' | 'female' | undefined {
	const value = cleanText(raw, 12).toLowerCase();
	if (value === 'male' || value === 'm' || value === '男' || value === '男生' || value === '男性') return 'male';
	if (value === 'female' || value === 'f' || value === '女' || value === '女生' || value === '女性') return 'female';
	return undefined;
}

function cleanClues(raw: unknown): IdentityClues {
	const clues: IdentityClues = {};
	if (!raw || typeof raw !== 'object') return clues;
	const obj = raw as Record<string, unknown>;
	const relation = cleanText(obj.relation, 40);
	if (relation) clues.relation = relation;
	const affiliation = cleanText(obj.affiliation, 60);
	if (affiliation) clues.affiliation = affiliation;
	const rawTraits = Array.isArray(obj.traits)
		? obj.traits
		: typeof obj.traits === 'string'
			? [obj.traits]
			: [];
	const traits = [...new Set(rawTraits.map((t) => cleanText(t, 30)).filter(Boolean))].slice(0, 6);
	if (traits.length > 0) clues.traits = traits;
	const gender = normalizeGender(obj.gender);
	if (gender) clues.gender = gender;
	return clues;
}

interface ClueAggregate {
	relations: string[];
	affiliations: string[];
	traits: string[];
	genders: Array<'male' | 'female'>;
}

/** 只汇总人类确认过的事件线索；AI 自动匹配/未确认推断不算后续依据 */
function aggregateConfirmedClues(person: LocalPerson): ClueAggregate {
	const aggregate: ClueAggregate = { relations: [], affiliations: [], traits: [], genders: [] };
	for (const event of person.events || []) {
		if (event.source !== 'user') continue;
		const clues = event.clues || {};
		if (clues.relation) aggregate.relations.push(clues.relation);
		if (clues.affiliation) aggregate.affiliations.push(clues.affiliation);
		if (clues.traits) aggregate.traits.push(...clues.traits);
		if (clues.gender) aggregate.genders.push(clues.gender);
	}
	aggregate.relations = [...new Set(aggregate.relations)];
	aggregate.affiliations = [...new Set(aggregate.affiliations)];
	aggregate.traits = [...new Set(aggregate.traits)];
	aggregate.genders = [...new Set(aggregate.genders)];
	return aggregate;
}

function hasConfirmedClues(aggregate: ClueAggregate): boolean {
	return aggregate.relations.length > 0
		|| aggregate.affiliations.length > 0
		|| aggregate.traits.length > 0
		|| aggregate.genders.length > 0;
}

function relationMatches(a: string, b: string): boolean {
	const na = normalizeKey(a);
	const nb = normalizeKey(b);
	if (!na || !nb) return false;
	return na === nb || na.includes(nb) || nb.includes(na);
}

function affiliationMatches(a: string, b: string): boolean {
	const na = normalizeKey(a);
	const nb = normalizeKey(b);
	if (!na || !nb) return false;
	return na === nb || na.includes(nb) || nb.includes(na);
}

function compareClues(mentionClues: IdentityClues, aggregate: ClueAggregate): {
	matched: string[];
	conflicts: string[];
} {
	const matched: string[] = [];
	const conflicts: string[] = [];
	if (mentionClues.relation && aggregate.relations.length > 0) {
		if (aggregate.relations.some((r) => relationMatches(r, mentionClues.relation!))) matched.push('relation');
		else conflicts.push('relation_conflict');
	}
	if (mentionClues.affiliation && aggregate.affiliations.length > 0) {
		if (aggregate.affiliations.some((a) => affiliationMatches(a, mentionClues.affiliation!))) matched.push('affiliation');
		else conflicts.push('affiliation_conflict');
	}
	if (mentionClues.traits && mentionClues.traits.length > 0 && aggregate.traits.length > 0) {
		const known = new Set(aggregate.traits.map(normalizeKey));
		if (mentionClues.traits.some((t) => known.has(normalizeKey(t)))) matched.push('traits');
	}
	if (mentionClues.gender && aggregate.genders.length > 0) {
		if (!aggregate.genders.includes(mentionClues.gender)) conflicts.push('gender_conflict');
	}
	// 性别/出现频率只参与冲突检测，不作为“匹配维度”，更不能单独决定同一人
	return { matched, conflicts };
}

// ---- 空状态与规范化 ----

export function createEmptyIdentityState(): IdentityState {
	return { version: IDENTITY_VERSION, people: {}, entries: {}, cases: [], lastUpdated: '' };
}

const normalizedStates = new WeakSet<IdentityState>();

function markNormalized(state: IdentityState): IdentityState {
	normalizedStates.add(state);
	return state;
}

function normalizeStoredReference(raw: unknown): ExtractedReference | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const pronoun = normalizePersonName(obj.pronoun);
	if (!pronoun || !isPronounName(pronoun)) return null;
	const resolvesRaw = Array.isArray(obj.resolvesTo)
		? obj.resolvesTo
		: typeof obj.resolvesTo === 'string'
			? [obj.resolvesTo]
			: [];
	const resolvesTo = [...new Set(
		resolvesRaw
			.map((r) => normalizePersonName(r))
			.filter((r) => r && !isPronounName(r) && isLikelyPersonName(r)),
	)];
	if (resolvesTo.length === 0) return null;
	const evidence = cleanText(obj.evidence, 200);
	if (!evidence) return null;
	return { pronoun, resolvesTo, evidence };
}

function normalizeStoredMention(raw: unknown): ExtractedPersonMention | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const surface = normalizePersonName(obj.surface);
	if (!surface || isPronounName(surface)) return null;
	const kind: ExtractedPersonMention['kind'] = obj.kind === 'alias' ? 'alias' : obj.kind === 'role' ? 'role' : 'name';
	const evidence = cleanText(obj.evidence, 400);
	if (!evidence) return null;
	const references = Array.isArray(obj.references)
		? obj.references.map(normalizeStoredReference).filter((r): r is ExtractedReference => r !== null)
		: [];
	return {
		surface,
		kind,
		evidence,
		interaction: cleanText(obj.interaction, 120),
		clues: cleanClues(obj.identityClues ?? obj.clues),
		references,
	};
}

function normalizeStoredExtraction(raw: unknown): EntryPersonExtraction | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const entryPath = typeof obj.entryPath === 'string' ? obj.entryPath : '';
	if (!entryPath) return null;
	const mentions = Array.isArray(obj.mentions)
		? obj.mentions.map(normalizeStoredMention).filter((m): m is ExtractedPersonMention => m !== null).slice(0, MAX_MENTIONS_PER_ENTRY)
		: [];
	const references = Array.isArray(obj.references)
		? obj.references.map(normalizeStoredReference).filter((r): r is ExtractedReference => r !== null)
		: [];
	return {
		entryPath,
		entryHash: typeof obj.entryHash === 'string' ? obj.entryHash : '',
		date: dayOf(obj.date),
		updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
		mentions,
		references,
	};
}

function normalizeStoredCandidate(raw: unknown): IdentityCandidate | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const personId = typeof obj.personId === 'string' ? obj.personId : '';
	if (!personId) return null;
	const basis: IdentityCandidate['basis'] = obj.basis === 'confirmed_alias' || obj.basis === 'clues' ? obj.basis : 'name';
	return {
		personId,
		name: typeof obj.name === 'string' ? obj.name : '',
		basis,
		reasons: Array.isArray(obj.reasons) ? obj.reasons.filter((r): r is string => typeof r === 'string').slice(0, 12) : [],
		conflict: obj.conflict === true,
		conflictReasons: Array.isArray(obj.conflictReasons) ? obj.conflictReasons.filter((r): r is string => typeof r === 'string').slice(0, 6) : [],
		matchedClues: Array.isArray(obj.matchedClues) ? obj.matchedClues.filter((r): r is string => typeof r === 'string').slice(0, 6) : undefined,
	};
}

const CASE_STATUSES: IdentityCaseStatus[] = ['pending', 'confirmed', 'uncertain'];
const RESOLUTIONS: IdentityResolution[] = ['match', 'new', 'uncertain', 'ambiguous'];
const MENTION_KINDS: IdentityMentionKind[] = ['name', 'alias', 'role', 'pronoun'];

function normalizeStoredCase(raw: unknown): PendingIdentityCase | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const id = typeof obj.id === 'string' ? obj.id : '';
	const entryPath = typeof obj.entryPath === 'string' ? obj.entryPath : '';
	const surface = normalizePersonName(obj.surface);
	if (!id || !entryPath || !surface) return null;
	const kind = MENTION_KINDS.includes(obj.kind as IdentityMentionKind) ? (obj.kind as IdentityMentionKind) : 'name';
	const resolution = RESOLUTIONS.includes(obj.resolution as IdentityResolution) ? (obj.resolution as IdentityResolution) : 'uncertain';
	const status = CASE_STATUSES.includes(obj.status as IdentityCaseStatus) ? (obj.status as IdentityCaseStatus) : 'pending';
	const evidence = cleanText(obj.evidence, 400);
	if (!evidence) return null;
	const kase: PendingIdentityCase = {
		id,
		entryPath,
		entryHash: typeof obj.entryHash === 'string' ? obj.entryHash : '',
		date: dayOf(obj.date),
		surface,
		kind,
		isPronoun: obj.isPronoun === true || kind === 'pronoun' || isPronounName(surface),
		evidence,
		interaction: cleanText(obj.interaction, 120),
		clues: cleanClues(obj.clues),
		references: Array.isArray(obj.references)
			? obj.references.map(normalizeStoredReference).filter((r): r is ExtractedReference => r !== null)
			: [],
		resolution,
		reasons: Array.isArray(obj.reasons) ? obj.reasons.filter((r): r is string => typeof r === 'string').slice(0, 12) : [],
		candidates: Array.isArray(obj.candidates)
			? obj.candidates.map(normalizeStoredCandidate).filter((c): c is IdentityCandidate => c !== null)
			: [],
		status,
	};
	if (obj.decidedBy === 'auto' || obj.decidedBy === 'user') kase.decidedBy = obj.decidedBy;
	if (typeof obj.decidedAt === 'string') kase.decidedAt = obj.decidedAt;
	if (typeof obj.chosenPersonId === 'string') kase.chosenPersonId = obj.chosenPersonId;
	if (typeof obj.chosenPersonName === 'string') kase.chosenPersonName = obj.chosenPersonName;
	return kase;
}

function normalizeStoredEvent(raw: unknown, personId: string): IdentityEvent | null {
	if (!raw || typeof raw !== 'object') return null;
	const obj = raw as Record<string, unknown>;
	const id = typeof obj.id === 'string' ? obj.id : '';
	const entryPath = typeof obj.entryPath === 'string' ? obj.entryPath : '';
	const evidence = cleanText(obj.evidence, 400);
	if (!id || !entryPath || !evidence) return null;
	const source: IdentityEvent['source'] = obj.source === 'local' || obj.source === 'user' ? obj.source : 'ai';
	const basisRaw = obj.basis;
	const basis: IdentityEvent['basis'] = basisRaw === 'user_confirm' || basisRaw === 'user_other' || basisRaw === 'user_new'
		? basisRaw
		: 'confirmed_alias';
	return {
		id,
		personId,
		entryPath,
		entryHash: typeof obj.entryHash === 'string' ? obj.entryHash : '',
		date: dayOf(obj.date),
		summary: cleanText(obj.summary, 160),
		evidence,
		clues: cleanClues(obj.clues),
		source,
		basis,
		createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : '',
	};
}

function normalizeAliases(raw: unknown): LocalPerson['aliases'] {
	const out: LocalPerson['aliases'] = [];
	if (!Array.isArray(raw)) return out;
	for (const item of raw) {
		if (!item || typeof item !== 'object') continue;
		const obj = item as Record<string, unknown>;
		const name = normalizePersonName(obj.name);
		if (!isAliasEligible(name)) continue;
		if (out.some((a) => normalizePersonName(a.name) === name)) continue;
		out.push({
			name,
			confirmedAt: typeof obj.confirmedAt === 'string' ? obj.confirmedAt : '',
			sourceDate: typeof obj.sourceDate === 'string' ? obj.sourceDate : undefined,
		});
		if (out.length >= MAX_ALIASES_PER_PERSON) break;
	}
	return out;
}

function normalizeStoredPeople(raw: unknown): Record<string, LocalPerson> {
	const people: Record<string, LocalPerson> = {};
	if (!raw || typeof raw !== 'object') return people;
	const usedIds = new Set<string>();
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== 'object') continue;
		const obj = value as Record<string, unknown>;
		const name = normalizePersonName(obj.name || key);
		if (!name || isPronounName(name) || !isLikelyPersonName(name)) continue;
		if (name.length < 2 && !isKinshipName(name)) continue;
		const idRaw = typeof obj.id === 'string' ? obj.id : '';
		const id = idRaw && !usedIds.has(idRaw) ? idRaw : uniqueId('pid', `load|${name}|${key}`, usedIds);
		usedIds.add(id);
		const events = Array.isArray(obj.events)
			? obj.events.map((e) => normalizeStoredEvent(e, id)).filter((e): e is IdentityEvent => e !== null)
			: [];
		// 同一人同一事件只保留一次
		const seenEvents = new Set<string>();
		const dedupedEvents: IdentityEvent[] = [];
		for (const event of events) {
			if (seenEvents.has(event.id)) continue;
			seenEvents.add(event.id);
			dedupedEvents.push(event);
		}
		const person: LocalPerson = {
			id,
			name,
			origin: obj.origin === 'user' ? 'user' : 'legacy',
			aliases: normalizeAliases(obj.aliases),
			events: dedupedEvents,
			createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : '',
			updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
		};
		if (typeof obj.profileKey === 'string') person.profileKey = obj.profileKey;
		people[id] = person;
	}
	return people;
}

function normalizeStoredEntries(raw: unknown): Record<string, EntryPersonExtraction> {
	const entries: Record<string, EntryPersonExtraction> = {};
	if (!raw || typeof raw !== 'object') return entries;
	for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
		const extraction = normalizeStoredExtraction(value);
		if (!extraction) continue;
		extraction.entryPath = path;
		entries[path] = extraction;
	}
	return entries;
}

function normalizeStoredCases(raw: unknown): PendingIdentityCase[] {
	if (!Array.isArray(raw)) return [];
	const out: PendingIdentityCase[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		const kase = normalizeStoredCase(item);
		if (!kase || seen.has(kase.id)) continue;
		seen.add(kase.id);
		out.push(kase);
	}
	return out;
}

function seedLegacyPeople(data: PluginData, state: IdentityState): void {
	const people = data.relationshipMap?.people || {};
	const existingNames = new Set(Object.values(state.people).map((p) => normalizePersonName(p.name)));
	const existingAliases = new Set<string>();
	for (const person of Object.values(state.people)) {
		for (const alias of person.aliases || []) {
			const aliasName = normalizePersonName(alias.name);
			if (aliasName) existingAliases.add(aliasName);
		}
	}
	for (const [key, profile] of Object.entries(people)) {
		const name = normalizePersonName(profile?.name || key);
		if (!name || isPronounName(name)) continue;
		if (!isLikelyPersonName(name)) continue;
		if (name.length < 2 && !isKinshipName(name)) continue;
		if (existingNames.has(name)) continue;
		// 人工已确认的别名不另建旧档案节点；旧 profile 的提及会在图上归一给所属人物
		if (existingAliases.has(name)) continue;
		const used = new Set(Object.keys(state.people));
		const id = uniqueId('pid', `legacy|${name}`, used);
		state.people[id] = {
			id,
			name,
			origin: 'legacy',
			aliases: [],
			events: [],
			profileKey: name,
			createdAt: '',
			updatedAt: '',
		};
		existingNames.add(name);
	}
}

function redirectCasesFromPerson(state: IdentityState, fromId: string, toId: string): void {
	const label = identityPersonLabel(state, toId);
	for (const kase of state.cases) {
		if (kase.chosenPersonId === fromId) {
			kase.chosenPersonId = toId;
			kase.chosenPersonName = label;
		}
		const seen = new Set<string>();
		const next: IdentityCandidate[] = [];
		for (const candidate of kase.candidates) {
			const mapped: IdentityCandidate = candidate.personId === fromId
				? { ...candidate, personId: toId, name: label, basis: 'confirmed_alias', reasons: [...new Set([...candidate.reasons, 'confirmed_alias'])] }
				: candidate;
			if (seen.has(mapped.personId)) continue;
			seen.add(mapped.personId);
			next.push(mapped);
		}
		kase.candidates = next;
	}
}

/**
 * 只有“人类已把某个称呼确认为另一人的别名”时，才把旧缓存自动生成、
 * 没有任何人工事件/别名的空占位人物吸收到别名所属人物，避免同名重复节点。
 */
function absorbSupersededLegacyPlaceholders(state: IdentityState): void {
	const aliasOwners = new Map<string, Set<string>>();
	for (const person of Object.values(state.people)) {
		for (const alias of person.aliases || []) {
			const key = normalizePersonName(alias.name);
			if (!key || isPronounName(key)) continue;
			const owners = aliasOwners.get(key);
			if (owners) owners.add(person.id);
			else aliasOwners.set(key, new Set([person.id]));
		}
	}
	for (const placeholder of Object.values(state.people)) {
		if (placeholder.origin !== 'legacy' || placeholder.events.length > 0 || placeholder.aliases.length > 0) continue;
		const placeholderName = normalizePersonName(placeholder.name);
		// 已有同名的独立人物（例如人工选择“新建同名人物”）时保留它，不能按别名把同名人吞掉
		const sameCanonicalCount = Object.values(state.people)
			.filter((p) => normalizePersonName(p.name) === placeholderName).length;
		if (sameCanonicalCount > 1) continue;
		const owners = aliasOwners.get(placeholderName);
		if (!owners || owners.size !== 1) continue;
		const targetId = [...owners][0]!;
		if (targetId === placeholder.id || !state.people[targetId]) continue;
		redirectCasesFromPerson(state, placeholder.id, targetId);
		delete state.people[placeholder.id];
	}
}

function normalizeIdentityState(raw: unknown, data: PluginData): IdentityState {
	const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	const state: IdentityState = {
		version: IDENTITY_VERSION,
		people: normalizeStoredPeople(obj.people),
		entries: normalizeStoredEntries(obj.entries),
		cases: normalizeStoredCases(obj.cases),
		lastUpdated: typeof obj.lastUpdated === 'string' ? obj.lastUpdated : '',
	};
	seedLegacyPeople(data, state);
	absorbSupersededLegacyPlaceholders(state);
	return markNormalized(state);
}

/** 取得（必要时规范化/迁移）本地身份档案。旧缓存没有 identity 时从关系表补齐人物 ID */
export function ensureIdentity(data: PluginData): IdentityState {
	const existing = data.identity;
	if (existing && existing.version === IDENTITY_VERSION && normalizedStates.has(existing)) {
		seedLegacyPeople(data, existing);
		absorbSupersededLegacyPlaceholders(existing);
		return existing;
	}
	const state = normalizeIdentityState(existing, data);
	data.identity = state;
	return state;
}

/** 人类确认过的人物需要绕开“本地正则必须有互动证据”的旧清理规则 */
export function getProtectedIdentityNames(identity: IdentityState | undefined): Set<string> {
	const out = new Set<string>();
	if (!identity || typeof identity !== 'object' || !identity.people) return out;
	for (const person of Object.values(identity.people)) {
		if (!person || typeof person !== 'object') continue;
		const name = normalizePersonName(person.name);
		if (!name) continue;
		const hasHumanAnchor = person.origin === 'user'
			|| (Array.isArray(person.aliases) && person.aliases.length > 0)
			|| (Array.isArray(person.events) && person.events.some((e) => e && e.source === 'user'));
		if (hasHumanAnchor) {
			out.add(name);
			for (const alias of person.aliases || []) {
				const aliasName = normalizePersonName(alias.name);
				if (aliasName && !isPronounName(aliasName)) out.add(aliasName);
			}
		}
	}
	return out;
}

// ---- 陈旧证据与兼容清理 ----

function purgePathRecords(state: IdentityState, entryPath: string): void {
	state.cases = state.cases.filter((c) => c.entryPath !== entryPath);
	for (const person of Object.values(state.people)) {
		person.events = person.events.filter((e) => e.entryPath !== entryPath);
	}
}

function reconcileIdentityState(data: PluginData, state: IdentityState): void {
	const entriesByPath = new Map<string, DiaryEntry>();
	for (const entry of data.entries || []) {
		if (entry && entry.path) entriesByPath.set(entry.path, entry);
	}

	for (const path of Object.keys(state.entries)) {
		const entry = entriesByPath.get(path);
		const extraction = state.entries[path];
		if (!entry || !extraction) {
			delete state.entries[path];
			continue;
		}
		const currentHash = entryHashOf(entry);
		if (extraction.entryHash && extraction.entryHash !== currentHash) {
			delete state.entries[path];
			continue;
		}
		const validMentions = extraction.mentions.every((m) => isEvidenceInEntry(entry, m.evidence));
		const validRefs = extraction.references.every((r) => isEvidenceInEntry(entry, r.evidence));
		if (!validMentions || !validRefs) delete state.entries[path];
	}

	state.cases = state.cases.filter((kase) => {
		const entry = entriesByPath.get(kase.entryPath);
		if (!entry) return false;
		const currentHash = entryHashOf(entry);
		if (kase.entryHash && kase.entryHash !== currentHash) return false;
		return isEvidenceInEntry(entry, kase.evidence);
	});

	const seenCases = new Set<string>();
	state.cases = state.cases.filter((kase) => {
		if (seenCases.has(kase.id)) return false;
		seenCases.add(kase.id);
		return true;
	});

	for (const person of Object.values(state.people)) {
		person.aliases = normalizeAliases(person.aliases);
		person.events = person.events.filter((event) => {
			const entry = entriesByPath.get(event.entryPath);
			if (!entry) return false;
			const currentHash = entryHashOf(entry);
			if (event.entryHash && event.entryHash !== currentHash) return false;
			return isEvidenceInEntry(entry, event.evidence);
		});
		const seenEvents = new Set<string>();
		person.events = person.events.filter((event) => {
			if (seenEvents.has(event.id)) return false;
			seenEvents.add(event.id);
			return true;
		});
		if (person.events.length > MAX_EVENTS_PER_PERSON) {
			person.events = [...person.events]
				.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
				.slice(-MAX_EVENTS_PER_PERSON);
		}
	}

	if (state.cases.length > MAX_CASES_TOTAL) {
		const resolvedCases = state.cases.filter((c) => c.status === 'confirmed');
		const dropIds = new Set(resolvedCases.slice(0, Math.max(0, state.cases.length - MAX_CASES_TOTAL)).map((c) => c.id));
		state.cases = state.cases.filter((c) => !dropIds.has(c.id));
	}
	absorbSupersededLegacyPlaceholders(state);
}

/** 全量状态清理入口：保留旧缓存兼容、清理陈旧证据并保护人工确认的人物 */
export function sanitizePluginState(data: PluginData): PluginData {
	const preProtected = getProtectedIdentityNames(data.identity);
	const base = sanitizePluginData(data, preProtected);
	const state = ensureIdentity(base);
	reconcileIdentityState(base, state);
	const allProtected = getProtectedIdentityNames(state);
	if (allProtected.size > 0) {
		base.relationshipMap = {
			...base.relationshipMap,
			people: sanitizePeopleMap(base.relationshipMap.people, base.entries, base.corrections, allProtected),
		};
	}
	base.identity = state;
	return base;
}

// ---- 候选召回与判定（全部本地） ----

interface IdentityIndex {
	aliasOwners: Map<string, string[]>;
	nameOwners: Map<string, string[]>;
}

function buildIdentityIndex(state: IdentityState): IdentityIndex {
	const aliasOwners = new Map<string, string[]>();
	const nameOwners = new Map<string, string[]>();
	const add = (map: Map<string, string[]>, key: string, id: string): void => {
		if (!key) return;
		const list = map.get(key);
		if (list) {
			if (!list.includes(id)) list.push(id);
		} else {
			map.set(key, [id]);
		}
	};
	for (const person of Object.values(state.people)) {
		const nameKey = normalizePersonName(person.name);
		add(nameOwners, nameKey, person.id);
		for (const alias of person.aliases || []) {
			const aliasName = normalizePersonName(alias.name);
			if (!aliasName || isPronounName(aliasName)) continue;
			add(aliasOwners, aliasName, person.id);
		}
	}
	return { aliasOwners, nameOwners };
}

export function identityPersonLabel(state: IdentityState, personId: string): string {
	const person = state.people[personId];
	if (!person) return '';
	const targetName = normalizePersonName(person.name);
	const sameName = Object.values(state.people)
		.filter((p) => normalizePersonName(p.name) === targetName)
		.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
	if (sameName.length <= 1) return person.name;
	const index = sameName.findIndex((p) => p.id === person.id) + 1;
	return `${person.name}（${index}）`;
}

interface EvaluatedMention {
	resolution: IdentityResolution;
	reasons: string[];
	candidates: IdentityCandidate[];
	autoPersonId?: string;
}

function evaluateCandidateList(
	surface: string,
	clues: IdentityClues,
	state: IdentityState,
	index: IdentityIndex,
): EvaluatedMention {
	const key = normalizePersonName(surface);
	const aliasIds = index.aliasOwners.get(key) || [];
	const nameIds = index.nameOwners.get(key) || [];
	const raw = new Map<string, { basis: IdentityCandidate['basis']; reasons: string[]; matchedClues: string[] }>();
	const addRaw = (id: string, basis: IdentityCandidate['basis'], reason: string, matchedClues: string[] = []): void => {
		const existing = raw.get(id);
		if (existing) {
			if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
			if (matchedClues.length > existing.matchedClues.length) existing.matchedClues = matchedClues;
			return;
		}
		raw.set(id, { basis, reasons: [reason], matchedClues: [...matchedClues] });
	};
	for (const id of aliasIds) addRaw(id, 'confirmed_alias', 'confirmed_alias');
	for (const id of nameIds) addRaw(id, 'name', 'name_match');

	// 跨篇召回：不同称呼也可凭已确认的多维身份线索被召回（至少 2 个独立维度，且无冲突）
	for (const person of Object.values(state.people)) {
		if (raw.has(person.id)) continue;
		const aggregate = aggregateConfirmedClues(person);
		if (!hasConfirmedClues(aggregate)) continue;
		const comparison = compareClues(clues, aggregate);
		if (comparison.conflicts.length === 0 && comparison.matched.length >= 2) {
			addRaw(person.id, 'clues', 'identity_clues', comparison.matched);
		}
	}

	const candidates: IdentityCandidate[] = [];
	for (const [personId, info] of raw) {
		const person = state.people[personId];
		if (!person) continue;
		const aggregate = aggregateConfirmedClues(person);
		const comparison = info.basis === 'clues'
			? { matched: info.matchedClues, conflicts: [] as string[] }
			: compareClues(clues, aggregate);
		const reasons = [...info.reasons];
		if (comparison.matched.length > 0 && !reasons.includes('identity_clues')) reasons.push('identity_clues');
		const matchedClues = [...new Set([...info.matchedClues, ...comparison.matched])];
		candidates.push({
			personId,
			name: identityPersonLabel(state, personId),
			basis: info.basis,
			reasons,
			conflict: comparison.conflicts.length > 0,
			conflictReasons: comparison.conflicts,
			matchedClues: matchedClues.length > 0 ? matchedClues : undefined,
		});
	}

	const basisRank = (basis: IdentityCandidate['basis']): number => basis === 'confirmed_alias' ? 0 : basis === 'name' ? 1 : 2;
	candidates.sort((a, b) => {
		if (a.conflict !== b.conflict) return a.conflict ? 1 : -1;
		const br = basisRank(a.basis) - basisRank(b.basis);
		if (br !== 0) return br;
		return a.name.localeCompare(b.name, 'zh') || a.personId.localeCompare(b.personId);
	});

	const clean = candidates.filter((c) => !c.conflict);
	const conflicted = candidates.filter((c) => c.conflict);
	let resolution: IdentityResolution;
	let reasons: string[] = [];
	let finalCandidates = candidates;
	let autoPersonId: string | undefined;

	if (candidates.length === 0) {
		resolution = 'new';
		reasons = ['no_candidate'];
	} else if (clean.length === 0) {
		resolution = 'uncertain';
		reasons = ['clue_conflict'];
	} else if (conflicted.length > 0) {
		resolution = 'ambiguous';
		reasons = ['multiple_candidates', 'clue_conflict'];
	} else if (clean.length === 1) {
		const only = clean[0]!;
		resolution = 'match';
		reasons = only.basis === 'confirmed_alias' ? ['confirmed_alias'] : only.reasons.slice();
		if (aliasIds.length === 1 && only.basis === 'confirmed_alias' && only.reasons.includes('confirmed_alias')) {
			autoPersonId = only.personId;
		}
	} else {
		// 多个无冲突候选：只有身份线索能唯一缩小到一个人时才给出“匹配”，否则保持“多义”
		const scored = clean.map((c) => ({ candidate: c, count: c.matchedClues?.length ?? 0 }));
		const max = Math.max(...scored.map((s) => s.count));
		if (max > 0) {
			const top = scored.filter((s) => s.count === max);
			if (top.length === 1) {
				resolution = 'match';
				reasons = ['identity_clues'];
				finalCandidates = [top[0]!.candidate];
			} else {
				resolution = 'ambiguous';
				reasons = ['multiple_candidates'];
				if (aliasIds.length > 1 || nameIds.length > 1) reasons.push('same_name_collision');
			}
		} else {
			resolution = 'ambiguous';
			reasons = ['multiple_candidates'];
			if (aliasIds.length > 1 || nameIds.length > 1) reasons.push('same_name_collision');
		}
	}

	return { resolution, reasons, candidates: finalCandidates, autoPersonId };
}

// ---- 单篇 AI 返回校验 ----

export interface RawPersonReference {
	pronoun?: unknown;
	resolvesTo?: unknown;
	evidence?: unknown;
}

export interface RawPersonMention {
	date?: unknown;
	surface?: unknown;
	kind?: unknown;
	evidence?: unknown;
	interaction?: unknown;
	identityClues?: unknown;
	references?: unknown;
	// 模型即使多给了 confidence/score/frequency，也会在校验时被忽略
	[key: string]: unknown;
}

interface ValidatedEntry {
	mentions: ExtractedPersonMention[];
	references: ExtractedReference[];
}

function validateEntryMentions(entry: DiaryEntry, rawList: RawPersonMention[]): ValidatedEntry {
	const content = entry.content || '';
	const mentions: ExtractedPersonMention[] = [];
	const references: ExtractedReference[] = [];
	const seenSurfaces = new Set<string>();
	const seenRefs = new Set<string>();

	const rawReferences: RawPersonReference[] = [];
	for (const raw of rawList) {
		if (!raw || typeof raw !== 'object') continue;
		if (Array.isArray(raw.references)) {
			for (const ref of raw.references) {
				if (ref && typeof ref === 'object') rawReferences.push(ref as RawPersonReference);
			}
		}
	}

	for (const ref of rawReferences) {
		const pronoun = normalizePersonName(ref.pronoun);
		if (!pronoun || !isPronounName(pronoun)) continue;
		const evidence = findVerbatimQuote(content, ref.evidence);
		if (!evidence || !normalizeKey(evidence).includes(normalizeKey(pronoun))) continue;
		const rawResolves = Array.isArray(ref.resolvesTo)
			? ref.resolvesTo
			: typeof ref.resolvesTo === 'string'
				? [ref.resolvesTo]
				: [];
		const resolvesTo = [...new Set(
			rawResolves
				.map((r) => normalizePersonName(r))
				.filter((r) => r && !isPronounName(r) && isLikelyPersonName(r) && content.includes(r)),
		)];
		if (resolvesTo.length === 0) continue;
		const key = `${pronoun}|${resolvesTo.join('>')}|${evidence}`;
		if (seenRefs.has(key)) continue;
		seenRefs.add(key);
		references.push({ pronoun, resolvesTo, evidence });
	}

	for (const raw of rawList) {
		if (!raw || typeof raw !== 'object') continue;
		const rawSurface = normalizePersonName(raw.surface);
		const rawKind = raw.kind === 'pronoun' ? 'pronoun' : raw.kind === 'alias' ? 'alias' : raw.kind === 'role' ? 'role' : 'name';
		// 代词不作为人物名进入档案；多人指代由 references 生成“多义”待确认项
		if (!rawSurface || rawKind === 'pronoun' || isPronounName(rawSurface)) continue;
		if (!isAliasEligible(rawSurface)) continue;
		const evidence = findVerbatimQuote(content, raw.evidence);
		if (!evidence) continue;
		if (!normalizeKey(evidence).includes(normalizeKey(rawSurface))) continue;
		// 沿用既有现实互动证据过滤，避免把地名/机构/书影音角色带进人物档案
		if (!hasInteractionEvidence(content, rawSurface)) continue;
		if (seenSurfaces.has(rawSurface)) continue;
		if (mentions.length >= MAX_MENTIONS_PER_ENTRY) break;
		seenSurfaces.add(rawSurface);
		const interaction = cleanText(raw.interaction, 120);
		const clues = cleanClues(raw.identityClues);
		const kind: ExtractedPersonMention['kind'] = rawKind === 'alias' ? 'alias' : rawKind === 'role' ? 'role' : 'name';
		mentions.push({
			surface: rawSurface,
			kind,
			evidence,
			interaction,
			clues,
			references: references.filter((r) => r.resolvesTo.includes(rawSurface)),
		});
	}

	// 附件引用的指代名字必须在本篇里真实出现（已由上面过滤）；保留篇内指代供结构存档
	return { mentions, references };
}

// ---- 事件与档案写入 ----

function addEventToPerson(person: LocalPerson, event: IdentityEvent): boolean {
	const index = person.events.findIndex((e) => e.id === event.id);
	if (index >= 0) {
		const existing = person.events[index]!;
		if (existing.source === 'user') return false;
		if (existing.evidence === event.evidence && existing.summary === event.summary) return false;
		person.events[index] = event;
		person.updatedAt = event.createdAt;
		return true;
	}
	person.events.push(event);
	person.events.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
	if (person.events.length > MAX_EVENTS_PER_PERSON) {
		person.events = person.events.slice(-MAX_EVENTS_PER_PERSON);
	}
	person.updatedAt = event.createdAt;
	return true;
}

function addConfirmedAlias(person: LocalPerson, rawName: string, now: string, sourceDate?: string): boolean {
	if (!isAliasEligible(rawName)) return false;
	const name = normalizePersonName(rawName);
	if (isPronounName(name)) return false;
	if (person.aliases.some((a) => normalizePersonName(a.name) === name)) return false;
	person.aliases.push({ name, confirmedAt: now, sourceDate });
	person.aliases.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
	if (person.aliases.length > MAX_ALIASES_PER_PERSON) {
		person.aliases = person.aliases.slice(-MAX_ALIASES_PER_PERSON);
	}
	person.updatedAt = now;
	return true;
}

function surfaceKeyOf(surface: string, isPronoun: boolean, references: ExtractedReference[]): string {
	if (!isPronoun) return surface;
	const ref = references[0];
	return `pronoun:${surface}:${ref ? ref.resolvesTo.join('>') : ''}`;
}

function makeEventId(personId: string, entryPath: string, entryHash: string, date: string, key: string): string {
	return `pe-${stableHash([personId, entryPath, entryHash, date, key].join('|'))}`;
}

function makeCaseId(entryPath: string, entryHash: string, date: string, key: string): string {
	return `pc-${stableHash([entryPath, entryHash, date, key].join('|'))}`;
}

function addAutoEvent(
	data: PluginData,
	person: LocalPerson,
	entry: DiaryEntry,
	entryHash: string,
	date: string,
	surface: string,
	isPronoun: boolean,
	references: ExtractedReference[],
	evidence: string,
	summary: string,
	clues: IdentityClues,
	source: 'ai' | 'local',
	now: string,
): IdentityEvent {
	const event: IdentityEvent = {
		id: makeEventId(person.id, entry.path, entryHash, date, surfaceKeyOf(surface, isPronoun, references)),
		personId: person.id,
		entryPath: entry.path,
		entryHash,
		date,
		summary: summary || (isPronoun ? `与${person.name}的互动` : `与${surface}的互动`),
		evidence,
		clues,
		source,
		basis: 'confirmed_alias',
		createdAt: now,
	};
	addEventToPerson(person, event);
	syncProfileFromPerson(data, person);
	return event;
}

function makeCaseBase(
	entry: DiaryEntry,
	entryHash: string,
	date: string,
	surface: string,
	kind: IdentityMentionKind,
	isPronoun: boolean,
	evidence: string,
	interaction: string,
	clues: IdentityClues,
	references: ExtractedReference[],
	evaluated: EvaluatedMention,
): PendingIdentityCase {
	const key = isPronoun ? surfaceKeyOf(surface, true, references) : `${kind}|${surface}`;
	return {
		id: makeCaseId(entry.path, entryHash, date, key),
		entryPath: entry.path,
		entryHash,
		date,
		surface,
		kind,
		isPronoun,
		evidence,
		interaction,
		clues,
		references,
		resolution: evaluated.resolution,
		reasons: evaluated.reasons,
		candidates: evaluated.candidates,
		status: 'pending',
	};
}

function makePronounCase(
	entry: DiaryEntry,
	entryHash: string,
	date: string,
	ref: ExtractedReference,
	state: IdentityState,
	index: IdentityIndex,
): PendingIdentityCase {
	const candidates: IdentityCandidate[] = [];
	const seen = new Set<string>();
	for (const antecedent of ref.resolvesTo) {
		const key = normalizePersonName(antecedent);
		for (const id of (index.aliasOwners.get(key) || [])) {
			if (seen.has(id)) continue;
			seen.add(id);
			candidates.push({
				personId: id,
				name: identityPersonLabel(state, id),
				basis: 'confirmed_alias',
				reasons: ['confirmed_alias'],
				conflict: false,
				conflictReasons: [],
			});
		}
		for (const id of (index.nameOwners.get(key) || [])) {
			if (seen.has(id)) continue;
			seen.add(id);
			candidates.push({
				personId: id,
				name: identityPersonLabel(state, id),
				basis: 'name',
				reasons: ['name_match'],
				conflict: false,
				conflictReasons: [],
			});
		}
	}
	candidates.sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.personId.localeCompare(b.personId));
	return {
		id: makeCaseId(entry.path, entryHash, date, `pronoun|${ref.pronoun}|${ref.resolvesTo.join('>')}`),
		entryPath: entry.path,
		entryHash,
		date,
		surface: ref.pronoun,
		kind: 'pronoun',
		isPronoun: true,
		evidence: ref.evidence,
		interaction: '代词可能指代多人，未自动合并',
		clues: {},
		references: [ref],
		resolution: 'ambiguous',
		reasons: ['multi_person_pronoun'],
		candidates,
		status: 'pending',
	};
}

interface ProcessContext {
	state: IdentityState;
	index: IdentityIndex;
	data: PluginData;
	entry: DiaryEntry;
	entryHash: string;
	date: string;
	now: string;
	source: 'ai' | 'local';
	sameHash: boolean;
	existingCases: Map<string, PendingIdentityCase>;
	emittedCaseIds: Set<string>;
}

function processCaseCandidate(
	ctx: ProcessContext,
	kase: PendingIdentityCase,
	autoPersonId?: string,
): void {
	ctx.emittedCaseIds.add(kase.id);
	const previous = ctx.sameHash ? ctx.existingCases.get(kase.id) : undefined;
	if (previous && previous.decidedBy === 'user' && (previous.status === 'confirmed' || previous.status === 'uncertain')) {
		// 同一篇内容重析时保留人工已做的确认/暂不确定，不被模型措辞变化覆盖
		ctx.state.cases.push(previous);
		return;
	}
	if (autoPersonId) {
		const person = ctx.state.people[autoPersonId];
		if (person) {
			const automatic: PendingIdentityCase = {
				...kase,
				status: 'confirmed',
				decidedBy: 'auto',
				decidedAt: ctx.now,
				chosenPersonId: person.id,
				chosenPersonName: identityPersonLabel(ctx.state, person.id),
			};
			ctx.state.cases.push(automatic);
			addAutoEvent(
				ctx.data,
				person,
				ctx.entry,
				ctx.entryHash,
				ctx.date,
				kase.surface,
				kase.isPronoun,
				kase.references,
				kase.evidence,
				kase.interaction,
				kase.clues,
				ctx.source,
				ctx.now,
			);
			return;
		}
	}
	// 本地离线模式：匹配/新人由既有本地关系图处理，只在多义或线索冲突时进入待确认
	if (ctx.source === 'local' && (kase.resolution === 'match' || kase.resolution === 'new')) {
		return;
	}
	ctx.state.cases.push(kase);
}

function applyEntryExtraction(
	data: PluginData,
	state: IdentityState,
	entry: DiaryEntry,
	validation: ValidatedEntry,
	now: string,
	source: 'ai' | 'local',
): void {
	const entryHash = entryHashOf(entry);
	const date = dayOf(entry.date);
	if (!entry.path || !date) return;
	const previous = state.entries[entry.path];
	const sameHash = !!previous && previous.entryHash === entryHash;
	const oldCasesForPath = state.cases.filter((c) => c.entryPath === entry.path);
	const existingCases = new Map<string, PendingIdentityCase>();
	for (const kase of oldCasesForPath) existingCases.set(kase.id, kase);
	if (!sameHash) purgePathRecords(state, entry.path);
	else {
		// 同一内容重析：先摘掉本路径旧 case，再按本轮结果重建；人工已决定的会原样放回
		state.cases = state.cases.filter((c) => c.entryPath !== entry.path);
	}

	const extraction: EntryPersonExtraction = {
		entryPath: entry.path,
		entryHash,
		date,
		updatedAt: now,
		mentions: validation.mentions,
		references: validation.references,
	};
	state.entries[entry.path] = extraction;

	const index = buildIdentityIndex(state);
	const ctx: ProcessContext = {
		state,
		index,
		data,
		entry,
		entryHash,
		date,
		now,
		source,
		sameHash,
		existingCases,
		emittedCaseIds: new Set<string>(),
	};

	// 单篇内提及：候选召回 + 本地判定
	for (const mention of extraction.mentions) {
		const evaluated = evaluateCandidateList(mention.surface, mention.clues, state, index);
		const kase = makeCaseBase(
			entry,
			entryHash,
			date,
			mention.surface,
			mention.kind,
			false,
			mention.evidence,
			mention.interaction,
			mention.clues,
			mention.references,
			evaluated,
		);
		processCaseCandidate(ctx, kase, evaluated.autoPersonId);
	}

	// 多义代词：同一代词在本篇可能指代多人，单列“多义”待确认，绝不自动合并或写别名
	for (const ref of extraction.references) {
		if (ref.resolvesTo.length <= 1) continue;
		if (ctx.emittedCaseIds.has(makeCaseId(entry.path, entryHash, date, `pronoun|${ref.pronoun}|${ref.resolvesTo.join('>')}`))) continue;
		const kase = makePronounCase(entry, entryHash, date, ref, state, index);
		processCaseCandidate(ctx, kase);
	}

	// 同一内容重析后，模型本轮不再给出的待处理/自动项移除；人工已决定的保留（不重复追加）
	if (!sameHash) return;
	for (const oldCase of oldCasesForPath) {
		if (oldCase.decidedBy !== 'user') continue;
		if (ctx.emittedCaseIds.has(oldCase.id)) continue;
		if (state.cases.some((c) => c.id === oldCase.id)) continue;
		state.cases.push(oldCase);
	}
}

// ---- AI 结果落地入口 ----

/**
 * 应用模型返回的单篇人物线索。
 * 只处理传入的 entries（本次获批分析的新增/修改日记），不会回扫旧日记。
 */
export function applyAIIdentityEvidence(
	data: PluginData,
	entries: DiaryEntry[],
	rawMentions: RawPersonMention[] | undefined,
): void {
	const targets = Array.isArray(entries) ? entries : [];
	if (targets.length === 0) return;
	const state = ensureIdentity(data);
	const now = new Date().toISOString();
	const byDate = new Map<string, RawPersonMention[]>();
	for (const raw of Array.isArray(rawMentions) ? rawMentions : []) {
		if (!raw || typeof raw !== 'object') continue;
		const day = dayOf(raw.date);
		if (!day) continue;
		const list = byDate.get(day);
		if (list) list.push(raw);
		else byDate.set(day, [raw]);
	}
	const processed = new Set<string>();
	for (const entry of targets) {
		if (!entry || !entry.path || processed.has(entry.path)) continue;
		processed.add(entry.path);
		const day = dayOf(entry.date);
		const validation = validateEntryMentions(entry, byDate.get(day) || []);
		applyEntryExtraction(data, state, entry, validation, now, 'ai');
	}
	state.lastUpdated = now;
}

// ---- 本地离线回退提取 ----

function extractLocalEvidenceSentence(content: string, name: string): string {
	const context = findMentionContext(content, name, 45);
	if (context) {
		const verbatim = findVerbatimQuote(content, context);
		if (verbatim) return verbatim;
	}
	const sentences = content.match(/[^。！？!?\n]+[。！？!?]?/g) || [];
	for (const sentence of sentences) {
		if (!sentence.includes(name)) continue;
		const trimmed = sentence.trim();
		if (trimmed && content.includes(trimmed)) return trimmed;
	}
	const index = content.indexOf(name);
	if (index < 0) return '';
	return content.slice(Math.max(0, index - 30), Math.min(content.length, index + name.length + 50)).trim();
}

function buildLocalValidation(entry: DiaryEntry): ValidatedEntry {
	const content = entry.content || '';
	const names = extractInteractionNames(content);
	const mentions: ExtractedPersonMention[] = [];
	for (const rawName of names) {
		if (mentions.length >= MAX_MENTIONS_PER_ENTRY) break;
		const surface = normalizePersonName(rawName);
		if (!isAliasEligible(surface)) continue;
		const evidence = extractLocalEvidenceSentence(content, surface);
		if (!evidence || !findVerbatimQuote(content, evidence)) continue;
		mentions.push({
			surface,
			kind: 'name',
			evidence,
			interaction: `日记中提到与${surface}的现实互动`,
			clues: {},
			references: [],
		});
	}
	return { mentions, references: [] };
}

/**
 * 本地规则回退：AI 关闭或不可用时仍建立本地人物档案与离线待确认项。
 * 若某篇已有同内容哈希的 AI 提取结果则跳过，不覆盖已保存的语义线索。
 */
export function applyLocalIdentityEvidence(data: PluginData, entries: DiaryEntry[]): void {
	const targets = Array.isArray(entries) ? entries : [];
	if (targets.length === 0) return;
	const state = ensureIdentity(data);
	const now = new Date().toISOString();
	const processed = new Set<string>();
	for (const entry of targets) {
		if (!entry || !entry.path || processed.has(entry.path)) continue;
		processed.add(entry.path);
		const hash = entryHashOf(entry);
		const existing = state.entries[entry.path];
		if (existing && existing.entryHash === hash) continue;
		const validation = buildLocalValidation(entry);
		applyEntryExtraction(data, state, entry, validation, now, 'local');
	}
	state.lastUpdated = now;
}

// ---- 人工决定与关系档案同步 ----

function createLocalPerson(
	data: PluginData,
	state: IdentityState,
	name: string,
	origin: LocalPerson['origin'],
	seed: string,
	now: string,
): LocalPerson {
	const used = new Set(Object.keys(state.people));
	const id = uniqueId('pid', seed, used);
	const profileKey = origin === 'user' && !data.relationshipMap.people?.[name] ? name : undefined;
	const person: LocalPerson = {
		id,
		name,
		origin,
		aliases: [],
		events: [],
		profileKey,
		createdAt: now,
		updatedAt: now,
	};
	state.people[id] = person;
	return person;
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

function syncProfileFromPerson(data: PluginData, person: LocalPerson): void {
	const profileKey = person.profileKey || person.name;
	if (!person.profileKey) return;
	const people = data.relationshipMap.people;
	const events = [...person.events].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
	const dateSet = new Map<string, string>();
	for (const event of events) {
		if (!dateSet.has(event.date)) dateSet.set(event.date, event.evidence);
	}
	const weeklyMap = new Map<string, number>();
	for (const date of dateSet.keys()) {
		const week = weekLabelOf(date);
		weeklyMap.set(week, (weeklyMap.get(week) || 0) + 1);
	}
	const weeklyFrequency: FrequencyRecord[] = [...weeklyMap.entries()]
		.map(([week, count]) => ({ week, count }))
		.sort((a, b) => a.week.localeCompare(b.week));

	let profile: PersonProfile | undefined = people[profileKey];
	if (!profile) {
		profile = {
			name: person.name,
			firstMention: '',
			lastMention: '',
			totalMentions: 0,
			weeklyFrequency: [],
			emotionalTone: 'calm',
			emotionalDistance: 0.5,
			mentions: [],
		};
		people[profileKey] = profile;
	}
	const existing = new Map(profile.mentions.map((m) => [`${dayOf(m.date)}|${m.context}`, m]));
	for (const event of events) {
		const key = `${event.date}|${event.evidence}`;
		if (existing.has(key)) continue;
		// 同一天同一人只补一条，避免多来源重复堆积
		const sameDay = profile.mentions.some((m) => dayOf(m.date) === event.date);
		if (sameDay) continue;
		const entry = (data.entries || []).find((e) => e.path === event.entryPath);
		const tone = entry?.emotionWords?.[0]?.category || 'calm';
		const mention = { date: event.date, context: event.evidence, emotionAtTime: tone };
		profile.mentions.push(mention);
		existing.set(key, mention);
	}
	profile.mentions.sort((a, b) => a.date.localeCompare(b.date));
	const dates = profile.mentions.map((m) => dayOf(m.date)).filter(Boolean).sort();
	if (dates.length > 0) {
		profile.firstMention = profile.firstMention && profile.firstMention < dates[0]! ? profile.firstMention : dates[0]!;
		profile.lastMention = profile.lastMention && profile.lastMention > dates[dates.length - 1]! ? profile.lastMention : dates[dates.length - 1]!;
	}
	profile.totalMentions = Math.max(profile.totalMentions || 0, profile.mentions.length);
	if (weeklyFrequency.length > 0) profile.weeklyFrequency = weeklyFrequency;
	data.relationshipMap.lastUpdated = new Date().toISOString();
}

function removeCaseEventFromPerson(state: IdentityState, caseId: string, personId: string): void {
	const person = state.people[personId];
	if (!person) return;
	// 事件 id 不包含 caseId，按 (entryPath, entryHash, date, surface/代词键) 重新推导
	const kase = state.cases.find((c) => c.id === caseId);
	if (!kase) return;
	const eventId = makeEventId(
		personId,
		kase.entryPath,
		kase.entryHash,
		kase.date,
		surfaceKeyOf(kase.surface, kase.isPronoun, kase.references),
	);
	person.events = person.events.filter((e) => e.id !== eventId);
}

/**
 * 人工决定：确认候选 / 选择其他人物 / 确认新人物 / 暂不确定。
 * 只有这里（人类操作）才会把人写进确认别名与关系历史；AI 推断不能直接成为依据。
 */
export function applyIdentityDecision(data: PluginData, decision: IdentityDecision): boolean {
	if (!decision || typeof decision.caseId !== 'string') return false;
	const state = ensureIdentity(data);
	const kase = state.cases.find((c) => c.id === decision.caseId);
	if (!kase) return false;
	if (kase.status === 'confirmed') return false;
	const now = new Date().toISOString();

	if (decision.action === 'uncertain') {
		// 重复点击“暂不确定”不应重复保存/重绘
		if (kase.status === 'uncertain' && kase.decidedBy === 'user') return false;
		kase.status = 'uncertain';
		kase.decidedBy = 'user';
		kase.decidedAt = now;
		state.lastUpdated = now;
		return true;
	}

	let targetPerson: LocalPerson | null = null;
	let basis: IdentityEvent['basis'] = 'user_confirm';

	const createNewPerson = (): LocalPerson | null => {
		if (kase.isPronoun || !isAliasEligible(kase.surface)) return null;
		return createLocalPerson(
			data,
			state,
			normalizePersonName(kase.surface),
			'user',
			`user|${normalizePersonName(kase.surface)}|${kase.entryPath}|${kase.id}`,
			now,
		);
	};

	if (decision.action === 'new') {
		targetPerson = createNewPerson();
		basis = 'user_new';
	} else if (decision.action === 'confirm') {
		if (decision.personId) {
			targetPerson = state.people[decision.personId] || null;
			basis = 'user_confirm';
		} else if (kase.resolution === 'new') {
			targetPerson = createNewPerson();
			basis = 'user_new';
		} else {
			const clean = kase.candidates.filter((c) => !c.conflict);
			const usable = clean.length > 0 ? clean : kase.candidates;
			if (usable.length !== 1) return false;
			targetPerson = state.people[usable[0]!.personId] || null;
			basis = 'user_confirm';
		}
	} else if (decision.action === 'other') {
		if (decision.personId === '__new__') {
			targetPerson = createNewPerson();
			basis = 'user_new';
		} else if (decision.personId) {
			targetPerson = state.people[decision.personId] || null;
			basis = 'user_other';
		}
	}

	if (!targetPerson) return false;

	// 人工确认过的称呼才成为永久别名；代词绝不写入
	if (!kase.isPronoun && isAliasEligible(kase.surface)) {
		addConfirmedAlias(targetPerson, kase.surface, now, kase.date);
		// 确认到既有/改选人物时，归一化旧缓存里同名的空占位节点；人工新建同名人物则保留为不同 ID
		if (basis !== 'user_new') absorbSupersededLegacyPlaceholders(state);
	}

	const eventId = makeEventId(
		targetPerson.id,
		kase.entryPath,
		kase.entryHash,
		kase.date,
		surfaceKeyOf(kase.surface, kase.isPronoun, kase.references),
	);
	const event: IdentityEvent = {
		id: eventId,
		personId: targetPerson.id,
		entryPath: kase.entryPath,
		entryHash: kase.entryHash,
		date: kase.date,
		summary: kase.interaction || (kase.isPronoun ? `与${targetPerson.name}的互动` : `与${kase.surface}的互动`),
		evidence: kase.evidence,
		clues: kase.clues,
		source: 'user',
		basis,
		createdAt: now,
	};
	// 如果该待确认项早先被确认到另一个人，先移除旧事件
	if (kase.chosenPersonId && kase.chosenPersonId !== targetPerson.id) {
		removeCaseEventFromPerson(state, kase.id, kase.chosenPersonId);
	}
	addEventToPerson(targetPerson, event);

	kase.status = 'confirmed';
	kase.decidedBy = 'user';
	kase.decidedAt = now;
	kase.chosenPersonId = targetPerson.id;
	kase.chosenPersonName = identityPersonLabel(state, targetPerson.id);
	state.lastUpdated = now;
	syncProfileFromPerson(data, targetPerson);
	return true;
}

// ---- 供 UI / 视图读取的轻量查询 ----

export function getUnresolvedIdentityCases(data: PluginData): PendingIdentityCase[] {
	const state = ensureIdentity(data);
	const entriesByPath = new Map<string, DiaryEntry>();
	for (const entry of data.entries || []) {
		if (entry && entry.path) entriesByPath.set(entry.path, entry);
	}
	return state.cases
		.filter((kase) => {
			if (kase.status !== 'pending' && kase.status !== 'uncertain') return false;
			const entry = entriesByPath.get(kase.entryPath);
			if (!entry) return false;
			const currentHash = entryHashOf(entry);
			if (kase.entryHash && kase.entryHash !== currentHash) return false;
			return isEvidenceInEntry(entry, kase.evidence);
		})
		.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

export interface IdentityPersonOption {
	id: string;
	label: string;
}

export function getKnownIdentityPeople(data: PluginData): IdentityPersonOption[] {
	const state = ensureIdentity(data);
	const options = Object.values(state.people)
		.map((person) => ({ id: person.id, label: identityPersonLabel(state, person.id) }))
		.sort((a, b) => a.label.localeCompare(b.label, 'zh') || a.id.localeCompare(b.id));
	return options;
}

export function getIdentityLabelForPerson(data: PluginData, personId: string): string {
	const state = ensureIdentity(data);
	return identityPersonLabel(state, personId);
}
