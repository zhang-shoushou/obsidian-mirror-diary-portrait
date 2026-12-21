// ============================================================
// 镜像 · 日记画像系统 — 分析引擎
// ============================================================

import type {
	DiaryEntry,
	RelationshipMap,
	PersonProfile,
	EmotionalTimeline,
	TimelineEntry,
	EmotionCategory,
	BehaviorPattern,
	SelfDisciplineItem,
	SelfDisciplineMention,
	InsightQuestion,
	WeeklyExecution,
	DisciplineStatus,
	PluginData,
	TurningPoint,
} from './types';
import { getWeekLabel } from './parser';
import {
	extractInteractionNames,
	findMentionContext,
	isLikelyPersonName,
	sanitizePeopleMap,
} from './people';
import { getProtectedIdentityNames } from './identity';

// ============================================================
// 关系网络分析
// ============================================================

export function analyzeRelationships(entries: DiaryEntry[]): RelationshipMap {
	const people: Record<string, PersonProfile> = {};
	// 每篇日记实际提到的有效人物；后续算频率时直接复用，避免依赖旧缓存里被污染的 mentionedNames
	const namesByEntry = new Map<DiaryEntry, string[]>();

	for (const entry of entries) {
		// 从正文重新识别，而不是信任旧缓存里的 mentionedNames：
		// 老数据里可能残留地名/机构/书名角色，且改版前解析的条目没有重新入库。
		const names = extractInteractionNames(entry.content || '');
		namesByEntry.set(entry, names);

		for (const name of names) {
			if (!isLikelyPersonName(name)) continue;

			if (!people[name]) {
				people[name] = {
					name,
					firstMention: entry.date,
					lastMention: entry.date,
					totalMentions: 0,
					weeklyFrequency: [],
					emotionalTone: 'calm',
					emotionalDistance: 0.5,
					mentions: [],
				};
			}

			const person = people[name]!;
			person.totalMentions++;
			person.lastMention = entry.date;

			const context = findMentionContext(entry.content || '', name, 40);

			const contextEmotions = entry.emotionWords.filter((ew) => context.includes(ew.word));
			const dominantEmotion: EmotionCategory = contextEmotions.length > 0
				? [...contextEmotions].sort((a, b) => b.confidence - a.confidence)[0]!.category
				: entry.emotionWords.length > 0
					? entry.emotionWords[0]!.category
					: 'calm';

			person.mentions.push({
				date: entry.date,
				context,
				emotionAtTime: dominantEmotion,
			});

			person.emotionalTone = dominantEmotion;
		}
	}

	// 计算每周频率和情感距离
	for (const person of Object.values(people)) {
		const weekMap = new Map<string, number>();
		const totalDays = entries.length;
		let daysWithMention = 0;

		for (const entry of entries) {
			const names = namesByEntry.get(entry) || [];
			if (names.includes(person.name)) {
				daysWithMention++;
				const week = getWeekLabel(entry.date);
				weekMap.set(week, (weekMap.get(week) || 0) + 1);
			}
		}

		person.weeklyFrequency = [...weekMap.entries()]
			.map(([week, count]) => ({ week, count }))
			.sort((a, b) => a.week.localeCompare(b.week));

		person.emotionalDistance = Math.max(0, 1 - (daysWithMention / Math.max(totalDays, 1)) * 2);
	}

	return {
		people,
		lastUpdated: new Date().toISOString(),
	};
}

// ============================================================
// 情绪时间线分析
// ============================================================

export function analyzeEmotionalTimeline(entries: DiaryEntry[], data: PluginData): EmotionalTimeline {
	const timelineEntries: TimelineEntry[] = entries.map((entry) => {
		const emotionCounts: Record<string, number> = {};
		for (const ew of entry.emotionWords) {
			emotionCounts[ew.category] = (emotionCounts[ew.category] || 0) + ew.confidence;
		}

		const distribution = {} as Record<EmotionCategory, number>;
		for (const [cat, count] of Object.entries(emotionCounts)) {
			distribution[cat as EmotionCategory] = count;
		}

		const sorted = Object.entries(emotionCounts).sort((a, b) => {
			if (b[1] !== a[1]) return b[1] - a[1];
			// 同分时不让「平静」或中性词抢先——有话可说的情绪优先
			const rank = (c: string) => (c === 'calm' ? 1 : c === 'neutral' ? 2 : 0);
			return rank(a[0]) - rank(b[0]);
		});
		// 一个情绪词都没检出时，如实标为「未识别」，不要假装成「平静」
		const dominantEmotion: EmotionCategory =
			sorted.length > 0 ? (sorted[0]![0] as EmotionCategory) : 'neutral';
		if (sorted.length === 0) distribution.neutral = 1;

		const triggerEvents = extractTriggerEvents(entry.content);
		const diaryExcerpt = entry.content.slice(0, 80).replace(/\n/g, ' ');

		const systemNote = generateEmotionNote(entry, dominantEmotion);

		return {
			date: entry.date,
			dominantEmotion,
			emotionDistribution: distribution,
			triggerEvents,
			diaryExcerpt,
			systemNote,
			type: 'normal',
			evidence: `检测到${entry.emotionWords.length}个情绪词，主导：${dominantEmotion}`,
		};
	});

	const turningPoints = detectTurningPoints(timelineEntries);

	for (const tp of turningPoints) {
		const entry = timelineEntries.find((e) => e.date === tp.date);
		if (entry) entry.type = 'turning_point';
	}

	return {
		entries: timelineEntries,
		milestones: data.milestones || [],
		turningPoints,
	};
}

function extractTriggerEvents(text: string): string[] {
	const events: string[] = [];
	const patterns = [
		/今天[^。！？\n]{2,30}[。！？]/g,
		/发生了[^。！？\n]{2,30}[。！？]/g,
		/[和跟与][^\s]{1,3}[^。！？\n]{2,20}[。！？]/g,
	];

	for (const pattern of patterns) {
		const matches = text.match(pattern);
		if (matches) {
			for (const m of matches) {
				if (m.length > 5 && m.length < 40 && !events.includes(m.trim())) {
					events.push(m.trim());
				}
			}
		}
	}

	return events.slice(0, 3);
}

function generateEmotionNote(entry: DiaryEntry, dominant: EmotionCategory): string {
	const hasSelfDiscipline = entry.selfDisciplineInstructions.length > 0;
	const hasNames = entry.mentionedNames.length > 0;
	const wordCount = entry.wordCount;

	if (dominant === 'calm' && wordCount > 500) {
		return '这篇日记篇幅较长，基调平静——你在认真梳理自己。';
	}
	if (dominant === 'anxiety' && hasSelfDiscipline) {
		return '你有觉察到自己正在焦虑，并尝试给自己指引。';
	}
	if (dominant === 'joy' && hasNames) {
		return '这一天你和他人的连接带来了快乐。';
	}
	if (dominant === 'sadness') {
		return '这一天的情绪底色是悲伤，你在允许自己感受。';
	}
	if (hasSelfDiscipline) {
		const firstInstr = entry.selfDisciplineInstructions[0]!;
		return `你在提醒自己${firstInstr.instruction}——你在努力与自己和解。`;
	}

	return '';
}

function detectTurningPoints(entries: TimelineEntry[]): TurningPoint[] {
	const turningPoints: TurningPoint[] = [];

	for (let i = 1; i < entries.length; i++) {
		const prev = entries[i - 1];
		const curr = entries[i];
		if (!prev || !curr) continue;

		if (prev.dominantEmotion !== curr.dominantEmotion) {
			const prevIntensity = Object.values(prev.emotionDistribution).reduce((a, b) => a + b, 0);
			const currIntensity = Object.values(curr.emotionDistribution).reduce((a, b) => a + b, 0);

			if (Math.abs(currIntensity - prevIntensity) > 1.5) {
				turningPoints.push({
					date: curr.date,
					title: `情绪转折：从${prev.dominantEmotion}到${curr.dominantEmotion}`,
					before: `${prev.dominantEmotion}（强度 ${prevIntensity.toFixed(1)}）`,
					after: `${curr.dominantEmotion}（强度 ${currIntensity.toFixed(1)}）`,
					evidence: `情绪强度变化 ${Math.abs(currIntensity - prevIntensity).toFixed(1)}`,
				});
			}
		}
	}

	return turningPoints;
}

// ============================================================
// 行为模式识别
// ============================================================

export function analyzePatterns(entries: DiaryEntry[], existingPatterns: BehaviorPattern[]): BehaviorPattern[] {
	const newPatterns: BehaviorPattern[] = [];

	const stressEntries = entries.filter((e) =>
		e.emotionWords.some((ew) => ew.category === 'anxiety' || ew.category === 'fear'),
	);
	if (stressEntries.length >= 3) {
		const avgWords = stressEntries.reduce((s, e) => s + e.wordCount, 0) / stressEntries.length;
		const overallAvg = entries.reduce((s, e) => s + e.wordCount, 0) / entries.length;

		if (avgWords > overallAvg * 1.3) {
			newPatterns.push({
				id: 'stress-response',
				title: '压力下的长篇书写',
				description: '在感到焦虑或恐惧的日子里，你的日记字数明显增加——写作可能是你应对压力的方式。',
				evidence: `压力日记平均 ${Math.round(avgWords)} 字 vs 总体平均 ${Math.round(overallAvg)} 字（增加 ${Math.round((avgWords / overallAvg - 1) * 100)}%）`,
				detectedAt: new Date().toISOString(),
				category: 'stress_response',
				occurrences: stressEntries.length,
			});
		}
	}

	const sdEntries = entries.filter((e) => e.selfDisciplineInstructions.length > 0);
	if (sdEntries.length >= 4) {
		newPatterns.push({
			id: 'self-discipline',
			title: '频繁的自我指引',
			description: '你在日记中经常给自己写下指令——你是一个有很强自我觉察意识的人，但同时也在对自己提出很多要求。',
			evidence: `${sdEntries.length}/${entries.length} 篇日记包含自我规训内容（${Math.round((sdEntries.length / entries.length) * 100)}%）`,
			detectedAt: new Date().toISOString(),
			category: 'work_habit',
			occurrences: sdEntries.length,
		});
	}

	// 按标题合并：同一条模式只保留一份，刷新时更新指标而不是重复追加
	const merged = [...existingPatterns];
	for (const np of newPatterns) {
		const idx = merged.findIndex((p) => p.title === np.title || p.id === np.id);
		if (idx >= 0) {
			merged[idx] = { ...merged[idx]!, ...np, detectedAt: merged[idx]!.detectedAt };
		} else {
			merged.push(np);
		}
	}
	return merged;
}

// ============================================================
// 自我规训追踪
// ============================================================

export function analyzeSelfDiscipline(
	entries: DiaryEntry[],
	existingItems: SelfDisciplineItem[],
): SelfDisciplineItem[] {
	const instructionMap = new Map<string, SelfDisciplineMention[]>();

	for (const entry of entries) {
		for (const sm of entry.selfDisciplineInstructions) {
			const key = normalizeInstruction(sm.instruction);
			if (!instructionMap.has(key)) instructionMap.set(key, []);
			instructionMap.get(key)!.push(sm);
		}
	}

	const items: SelfDisciplineItem[] = [];
	const existingMap = new Map(existingItems.map((ei) => [normalizeInstruction(ei.instruction), ei]));

	for (const [key, mentions] of instructionMap) {
		const sorted = mentions.sort((a, b) => a.date.localeCompare(b.date));
		const firstItem = sorted[0];
		const lastItem = sorted[sorted.length - 1];
		if (!firstItem || !lastItem) continue;

		const instruction = firstItem.instruction;

		const weekMap = new Map<string, { mentioned: boolean }>();
		for (const m of sorted) {
			const week = getWeekLabel(m.date);
			if (!weekMap.has(week)) weekMap.set(week, { mentioned: true });
		}

		const weeklyExecution: WeeklyExecution[] = [...weekMap.entries()]
			.map(([week, _data]) => ({
				week,
				executionRate: 100,
			}))
			.sort((a, b) => a.week.localeCompare(b.week));

		const status = determineDisciplineStatus(sorted);

		const existing = existingMap.get(key);
		let insight = existing?.insight;

		if (status === 'repeated_unexecuted' && !insight) {
			insight = `这个指令你已经写下${sorted.length}次了——是什么在阻碍你？`;
		} else if (status === 'persisting' && !insight) {
			insight = '你正在持续践行这个承诺。';
		} else if (status === 'internalized' && !insight) {
			insight = '这个指令已经成为你的一部分，不再需要刻意提醒。';
		}

		items.push({
			instruction,
			status,
			firstMention: firstItem.date,
			lastMention: lastItem.date,
			totalMentions: sorted.length,
			weeklyExecution,
			insight,
			evidence: existing?.evidence,
		});
	}

	return items;
}

function normalizeInstruction(instruction: string): string {
	return instruction.replace(/[，。！？、\s]/g, '');
}

function determineDisciplineStatus(mentions: SelfDisciplineMention[]): DisciplineStatus {
	const firstMention = mentions[0];
	const lastMention = mentions[mentions.length - 1];
	if (!firstMention || !lastMention) return 'persisting';

	const firstDate = new Date(firstMention!.date);
	const lastDate = new Date(lastMention!.date);
	if (isNaN(firstDate.getTime()) || isNaN(lastDate.getTime())) return 'persisting';

	const daysSpan = (lastDate.getTime() - firstDate.getTime()) / 86400000;

	if (daysSpan > 30 && mentions.length >= 2) {
		const lastMentionDaysAgo = (new Date().getTime() - lastDate.getTime()) / 86400000;
		if (lastMentionDaysAgo > 14) return 'internalized';
	}

	if (mentions.length >= 3 && daysSpan > 14) {
		return 'repeated_unexecuted';
	}

	return 'persisting';
}

// ============================================================
// 主动提问生成
// ============================================================

// ============================================================
// 洞察池：让洞察跨刷新累积，而不是每次整表覆盖
// ============================================================

/** 去掉标点与空白，用于比较两句话是不是同一个意思（保留数字，数字往往是区分点） */
export function normalizeForCompare(text: string): string {
	return text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

/** 字符二元组，用来算相似度（中文分词不可靠，用二元组更稳） */
function bigrams(text: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < text.length - 1; i++) {
		out.push(text.slice(i, i + 2));
	}
	if (out.length === 0 && text.length === 1) out.push(text);
	return out;
}

/** Dice 系数：0~1，越大越像 */
export function similarity(a: string, b: string): number {
	const ba = bigrams(a);
	const bb = bigrams(b);
	if (ba.length === 0 || bb.length === 0) return 0;
	const pool = new Map<string, number>();
	for (const g of bb) pool.set(g, (pool.get(g) || 0) + 1);
	let overlap = 0;
	for (const g of ba) {
		const n = pool.get(g) || 0;
		if (n > 0) {
			overlap++;
			pool.set(g, n - 1);
		}
	}
	return (2 * overlap) / (ba.length + bb.length);
}

/** 稳定 id：同样的问题永远得到同一个 id，不依赖时间与随机数 */
export function stableInsightId(q: Pick<InsightQuestion, 'pattern' | 'question' | 'relatedDimension'>): string {
	const seed = `${q.relatedDimension}|${normalizeForCompare(q.pattern + q.question)}`;
	let hash = 5381;
	for (let i = 0; i < seed.length; i++) {
		hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
	}
	return `iq-${(hash >>> 0).toString(36)}`;
}

const SIMILAR_THRESHOLD = 0.62;
/** 连续几次分析都没再命中，才把洞察归档 */
const MISS_THRESHOLD = 2;
/** 同时「当前成立」的洞察上限，超出后旧的自动归档，避免越积越多 */
const MAX_ACTIVE = 12;
/** 归档洞察最多保留多少条，防止无限增长 */
const MAX_RESOLVED_KEPT = 60;

/**
 * 把本次分析出的洞察合并进已有洞察池：
 * - 与旧洞察足够相似的 → 视为同一条，只更新「最近命中时间/次数」，保留用户的回应
 * - 全新的 → 追加
 * - 以前有、本次没再出现的 → 标记 resolved 归档，不删除
 */
export function mergeInsightQuestions(
	existing: InsightQuestion[] | undefined,
	incoming: InsightQuestion[],
): InsightQuestion[] {
	const now = new Date().toISOString();
	const pool: InsightQuestion[] = (existing || []).map((q) => ({ ...q }));
	const touched = new Set<number>();

	for (const inc of incoming) {
		const nInc = normalizeForCompare(inc.pattern + inc.question);

		let bestIdx = -1;
		let bestSim = 0;
		pool.forEach((old, idx) => {
			if (old.relatedDimension !== inc.relatedDimension) return;
			const sim = similarity(nInc, normalizeForCompare(old.pattern + old.question));
			if (sim > bestSim) {
				bestSim = sim;
				bestIdx = idx;
			}
		});

		if (bestIdx >= 0 && bestSim >= SIMILAR_THRESHOLD) {
			const old = pool[bestIdx]!;
			// 同一条洞察再次出现：刷新时间与次数，保留 createdAt / acknowledged / userNote
			old.lastSeenAt = now;
			old.timesSeen = (old.timesSeen || 1) + 1;
			old.status = 'active';
			old.missCount = 0;
			old.resolvedAt = undefined;
			if (!old.pattern) old.pattern = inc.pattern;
			if (!old.question) old.question = inc.question;
			touched.add(bestIdx);
		} else {
			pool.push({
				...inc,
				id: stableInsightId(inc),
				createdAt: inc.createdAt || now,
				acknowledged: inc.acknowledged ?? false,
				lastSeenAt: now,
				timesSeen: 1,
				status: 'active',
			});
			touched.add(pool.length - 1);
		}
	}

	// 本次未命中的旧洞察 → 归档（历史仍在，可以回看）
	// 但本轮一条新洞察都没有时，说明是分析失败/数据不足，不能拿这个当"洞察已消失"
	// 另外用连续未命中做迟滞：AI 措辞每轮都变，一次没命中不代表这条洞察失效了
	const shouldArchive = incoming.length > 0;
	pool.forEach((q, idx) => {
		if (!shouldArchive) return;
		if (touched.has(idx)) return;
		if (!q.status || q.status === 'active') {
			q.missCount = (q.missCount || 0) + 1;
			if (q.missCount >= MISS_THRESHOLD) {
				q.status = 'resolved';
				q.resolvedAt = now;
			}
		}
	});

	// 老数据 id 是随机生成的，补齐成稳定 id
	pool.forEach((q) => {
		if (!q.id || q.id.startsWith('ai-q-')) q.id = stableInsightId(q);
		if (!q.lastSeenAt) q.lastSeenAt = q.createdAt || now;
	});

	// 控制归档数量：用户回应过的永久保留，其余只留最近的
	const resolved = pool
		.filter((q) => q.status === 'resolved')
		.sort((a, b) => (b.resolvedAt || '').localeCompare(a.resolvedAt || ''));
	const keepIds = new Set(
		resolved
			.filter((q, i) => i < MAX_RESOLVED_KEPT || q.acknowledged || q.userNote)
			.map((q) => q.id),
	);

	let kept = pool.filter((q) => q.status !== 'resolved' || keepIds.has(q.id));

	// 当前成立的超过上限时，把最早命中的归档，避免洞察越积越多
	const activeList = kept
		.filter((q) => q.status !== 'resolved')
		.sort((a, b) => (b.lastSeenAt || b.createdAt).localeCompare(a.lastSeenAt || a.createdAt));
	if (activeList.length > MAX_ACTIVE) {
		const overflow = new Set(activeList.slice(MAX_ACTIVE).map((q) => q.id));
		kept = kept.map((q) =>
			overflow.has(q.id) ? { ...q, status: 'resolved' as const, resolvedAt: now } : q,
		);
	}

	// 当前成立的排在前面，其余按最近命中时间倒序
	return kept.sort((a, b) => {
		const aRes = a.status === 'resolved' ? 1 : 0;
		const bRes = b.status === 'resolved' ? 1 : 0;
		if (aRes !== bRes) return aRes - bRes;
		return (b.lastSeenAt || b.createdAt).localeCompare(a.lastSeenAt || a.createdAt);
	});
}

export function generateInsightQuestions(data: PluginData): InsightQuestion[] {
	const questions: InsightQuestion[] = [];

	const people = Object.values(data.relationshipMap.people).filter((p) => p && isLikelyPersonName(p.name));
	for (const person of people) {
		if (person.totalMentions >= 3) {
			const recentWeeks = person.weeklyFrequency.slice(-3);
			const olderWeeks = person.weeklyFrequency.slice(-6, -3);
			const recentAvg = recentWeeks.reduce((s, w) => s + w.count, 0) / Math.max(recentWeeks.length, 1);
			const olderAvg = olderWeeks.reduce((s, w) => s + w.count, 0) / Math.max(olderWeeks.length, 1);

			if (recentAvg === 0 && olderAvg > 0) {
				questions.push({
					id: '',
					pattern: `${person.name}的提及频率下降`,
					question: `你之前频繁提到${person.name}，但最近很少出现了——ta从你的世界里淡出了，还是在你的心里更清晰了？`,
					relatedDimension: 'relationship',
					createdAt: new Date().toISOString(),
					acknowledged: false,
				});
			}
		}
	}

	for (const item of data.selfDisciplineItems) {
		if (item.status === 'repeated_unexecuted' && item.totalMentions >= 3) {
			questions.push({
				id: '',
				pattern: '反复写下但未执行的指令',
				question: `"${item.instruction}"——你已经对自己说了${item.totalMentions}次。你觉得你在等什么？`,
				relatedDimension: 'discipline',
				createdAt: new Date().toISOString(),
				acknowledged: false,
			});
			break;
		}
	}

	if (data.emotionalTimeline.entries.length >= 5) {
		const recent = data.emotionalTimeline.entries.slice(-5);
		const calmDays = recent.filter((e) => e.dominantEmotion === 'calm').length;
		if (calmDays >= 4) {
			questions.push({
				id: '',
				pattern: '持续的平静',
				question: '最近你的日记很平静——这是真正的安宁，还是你不再对自己倾诉了？',
				relatedDimension: 'emotion',
				createdAt: new Date().toISOString(),
				acknowledged: false,
			});
		}
	}

	// 疲惫：口语里最常被写下来的状态，但旧词表完全没覆盖
	if (data.emotionalTimeline.entries.length >= 5) {
		const recent = data.emotionalTimeline.entries.slice(-7);
		const tiredDays = recent.filter((e) => e.dominantEmotion === 'exhaustion').length;
		if (tiredDays >= 3) {
			questions.push({
				id: '',
				pattern: '反复写下的疲惫',
				question: `最近 ${recent.length} 篇里，你有 ${tiredDays} 篇的主导情绪是疲惫。这份累是身体上的，还是心里撑得太久了？`,
				relatedDimension: 'emotion',
				createdAt: new Date().toISOString(),
				acknowledged: false,
			});
		}
	}

	return questions.map((q) => ({ ...q, id: stableInsightId(q) }));
}

// ============================================================
// 全量分析入口
// ============================================================

export function runFullAnalysis(data: PluginData): PluginData {
	const entries = data.entries;
	const relationshipMap = analyzeRelationships(entries);
	// 保留旧缓存里仍然有正文证据的人（本地规则可能漏掉的昵称/别名），
	// 以及用户手动纠正确认过的现实人物；无证据的历史误识别仍会被清掉。
	const prevPeople = data.relationshipMap?.people;
	if (prevPeople) {
		const validPrev = sanitizePeopleMap(prevPeople, entries, data.corrections, getProtectedIdentityNames(data.identity));
		for (const [name, profile] of Object.entries(validPrev)) {
			if (!relationshipMap.people[name]) relationshipMap.people[name] = profile;
		}
	}
	data.relationshipMap = relationshipMap;
	data.emotionalTimeline = analyzeEmotionalTimeline(entries, data);
	data.patterns = analyzePatterns(entries, data.patterns);
	data.selfDisciplineItems = analyzeSelfDiscipline(entries, data.selfDisciplineItems);
	// 合并而不是覆盖：历史洞察与用户的回应都不会因为一次刷新丢掉
	data.insightQuestions = mergeInsightQuestions(
		data.insightQuestions,
		generateInsightQuestions(data),
	);

	return data;
}
