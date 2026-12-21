// ============================================================
// 镜像 · 日记画像系统 — 全量 AI 分析（DeepSeek 驱动）
// ============================================================

import { requestUrl } from 'obsidian';
import type {
	PluginData,
	DiaryEntry,
	InsightQuestion,
	PersonProfile,
	TimelineEntry,
	TurningPoint,
	BehaviorPattern,
	EmotionCategory,
	DisciplineStatus,
	WeeklyExecution,
} from './types';
import { mergeInsightQuestions, stableInsightId, normalizeForCompare, similarity } from './analysis';
import {
	collectEvidenceMentions,
	computeWeeklyFrequency,
	hasInteractionEvidence,
	isKinshipName,
	isLikelyPersonName,
	normalizePersonName,
	sanitizePeopleMap,
} from './people';
import {
	applyAIIdentityEvidence,
	getProtectedIdentityNames,
	type RawPersonMention,
} from './identity';

const API_URL = 'https://api.deepseek.com/v1/chat/completions';

// ---- 模型与额度 ----
// DeepSeek 官方模型与价格页当前列出 deepseek-flash（deepseek-chat 已不在当前模型列表中）；分析与对话共用
export const DEEPSEEK_MODEL = 'deepseek-flash';
const MODEL = DEEPSEEK_MODEL;
// 单次请求允许生成的最大 token（不含输入）。
// deepseek-flash 默认开启思考模式；下方显式传 thinking: { type: 'disabled' }，
// 让这 8000 token 全部用于最终 JSON 输出；若输出仍被截断，analyzeWithSplit 会拆批重试。
const MAX_OUTPUT_TOKENS = 8000;
// 一次请求大致能容纳的日记正文字数（1M 上下文，这里只是为控制单次成本与延迟）
const MAX_BATCH_CHARS = 12000;
// 单批最多篇数
const MAX_BATCH_COUNT = 15;
// 单篇最多送入的字数
const MAX_ENTRY_CHARS = 800;
// 画像的展示上限：全量重算会反复产出措辞不同的同类条目，
// 不设上限的话几次刷新就能堆到上百条，用户根本看不完。
const MAX_PATTERNS = 20;
const MAX_DISCIPLINES = 15;
// 标题层面的「同一件事」判定阈值。标题很短，二元组重合度天然偏低，
// 所以比洞察文本用的 0.62 更宽松。
const TITLE_SIMILAR_THRESHOLD = 0.45;
/**
 * 分析口径版本号。改了提示词或数据结构（比如新增 reason 字段）就 +1，
 * 插件启动时会发现版本不一致并自动重算一次，避免旧数据缺字段还要手动点「重新分析全部」。
 * 注意：人物关系过滤依赖本地正文校验，加载时就会清理旧缓存，不需要为此递增版本触发联网重算。
 */
export const ANALYSIS_VERSION = 2;

/** 发送前开关/授权检查失败时抛出，调用方据此保留原画像且不落盘 */
export class AIAnalysisCancelledError extends Error {
	constructor() {
		super('AI 分析已停止：设置已关闭或未授权');
		this.name = 'AIAnalysisCancelledError';
	}
}

export interface AIRunOptions {
	/** 每批请求发送前调用；返回 false 立即停止后续批次 */
	shouldSend?: () => boolean;
}

async function callDeepSeek(apiKey: string, systemPrompt: string, userPrompt: string, maxTokens = MAX_OUTPUT_TOKENS): Promise<string> {
	const response = await requestUrl({
		url: API_URL,
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'Authorization': `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			model: MODEL,
			messages: [
				{ role: 'system', content: systemPrompt },
				{ role: 'user', content: userPrompt },
			],
			temperature: 0.7,
			max_tokens: maxTokens,
			// 关键：关闭思考模式。开启时 reasoning 会先吃掉整个 max_tokens 额度，
			// 正文可能返回空字符串（finish_reason=length），解析必然失败。
			thinking: { type: 'disabled' },
			// 要求模型输出严格 JSON，避免被 markdown 包裹或多说闲话
			response_format: { type: 'json_object' },
		}),
	});

	const data = response.json as {
		choices?: Array<{
			message?: { content?: string };
			finish_reason?: string;
		}>;
		error?: { message?: string };
	};

	if (data.error) {
		throw new Error(`API 报错：${data.error.message || '未知错误'}`);
	}
	if (!data.choices || data.choices.length === 0) {
		throw new Error('API 返回为空');
	}

	const choice = data.choices[0]!;
	const content = choice.message?.content || '';

	// 被 max_tokens 截断时明确报错，交给上层缩小批次重试，避免静默丢数据
	if (choice.finish_reason === 'length') {
		throw new Error('OUTPUT_TRUNCATED');
	}
	if (!content.trim()) {
		throw new Error('模型返回内容为空');
	}
	return content;
}

// ============================================================
// 全量 AI 分析：发送日记原文，让模型提取一切
// ============================================================

export async function runAIAnalysis(
	apiKey: string,
	data: PluginData,
	targets?: DiaryEntry[],
	onProgress?: (succeededDates: string[]) => void,
	onBatch?: (done: number, total: number) => void,
	options?: AIRunOptions,
): Promise<PluginData> {
	const checkCanSend = (): void => {
		if (options?.shouldSend && !options.shouldSend()) throw new AIAnalysisCancelledError();
	};
	checkCanSend();
	if (!apiKey || data.entries.length === 0) return data;

	// 增量：只分析本次指定的日记；未指定（undefined）时才退化为全量。
	// 传入空数组表示本次没有需要分析的日记（例如只删除了日记），不应误发全部内容。
	const source = targets ?? data.entries;
	if (source.length === 0) return data;

	// 准备日记数据：单篇过长时截断，避免个别长文挤爆单批
	const diaryList = source.map(e => ({
		date: e.date,
		content: e.content.slice(0, MAX_ENTRY_CHARS).replace(/\n+/g, '\n').trim(),
	}));

	// 分批：同时受「篇数」和「总字数」两个上限约束
	const batches: Array<typeof diaryList> = [];
	let current: typeof diaryList = [];
	let currentChars = 0;
	for (const item of diaryList) {
		const len = item.content.length;
		const wouldOverflow =
			current.length >= MAX_BATCH_COUNT || currentChars + len > MAX_BATCH_CHARS;
		if (current.length > 0 && wouldOverflow) {
			batches.push(current);
			current = [];
			currentChars = 0;
		}
		current.push(item);
		currentChars += len;
	}
	if (current.length > 0) batches.push(current);

	// 收集所有批次的分析结果
	const allResults: AIMergedResult = {
		relationships: [],
		emotions: [],
		patterns: [],
		disciplines: [],
		questions: [],
		milestones: [],
		turningPoints: [],
		personMentions: [],
	};

	let successBatches = 0;
	let failedBatches = 0;
	// 这一轮真正分析成功的日记日期；没成功的下次刷新会重试
	const succeededDates = new Set<string>();

/**
 * 分析一个批次。万一输出被截断，就把批次拆成两半重试，
 * 而不是直接放弃这一批的数据。
 */
	const analyzeWithSplit = async (batch: typeof diaryList, depth = 0): Promise<number> => {
		if (batch.length === 0) return 0;
		checkCanSend();
		try {
			const batchResult = await analyzeBatch(apiKey, batch, 0, 1);
			mergeResults(allResults, batchResult);
			// 记录这一批确实分析成功的日期，只有这些日记才该被标记为「已分析」
			for (const d of batch) succeededDates.add(d.date);
			return 1;
		} catch (e) {
			if (e instanceof AIAnalysisCancelledError) throw e;
			const msg = e instanceof Error ? e.message : String(e);
			// 截断或内容为空时拆批重试，最多拆 3 层，避免无限递归
			const splittable = msg === 'OUTPUT_TRUNCATED' || msg.includes('为空') || msg.includes('JSON');
			if (splittable && batch.length > 1 && depth < 3) {
				const mid = Math.ceil(batch.length / 2);
				const a = await analyzeWithSplit(batch.slice(0, mid), depth + 1);
				const b = await analyzeWithSplit(batch.slice(mid), depth + 1);
				return a + b;
			}
			console.error('[镜像] AI 批次失败：', msg);
			return -1;
		}
	};

	for (let i = 0; i < batches.length; i++) {
		// 每批请求发送前重新检查当前开关与授权，关闭后立即停发后续批次
		checkCanSend();
		const ok = await analyzeWithSplit(batches[i]!);
		if (ok > 0) successBatches += 1;
		else failedBatches += 1;
		onBatch?.(i + 1, batches.length);
	}

	// 全部批次都失败时，宁可保持原样，也不要用空结果覆盖已有画像
	if (successBatches === 0) {
		console.warn('[镜像] AI 分析全部失败，保留上一次的画像数据');
		throw new Error('AI 分析全部失败，已保留原有画像（请检查 API Key 与额度）');
	}

	if (failedBatches > 0) {
		console.warn(`[镜像] ${failedBatches} 个批次失败，相关日记将在下次刷新时重试`);
	}

	// 合并结果前再检查一次，避免请求期间关闭开关后仍把结果写入画像
	checkCanSend();
	// 将 AI 结果合并进现有画像（增量的关键：不整表覆盖）
	data = applyAIAnalysis(data, allResults, source.map(e => e.path));
	// 仅把本次真正分析成功的日记交给本地身份消歧；跨篇候选只在本地召回，不回传给模型
	const succeededEntries = source.filter(e => succeededDates.has(e.date));
	applyAIIdentityEvidence(data, succeededEntries, allResults.personMentions);
	onProgress?.([...succeededDates]);
	return data;
}

// ---- 单批分析 ----

interface AIMergedResult {
	relationships: AIRelation[];
	emotions: AIEmotion[];
	patterns: AIPattern[];
	disciplines: AIDiscipline[];
	questions: AIQuestion[];
	milestones: AIMilestone[];
	turningPoints: AITurningPoint[];
	/** 结构化人物线索：只来自本批日记原文，由本地做跨篇消歧 */
	personMentions: RawPersonMention[];
}

interface AIRelation {
	name: string;
	totalMentions: number;
	emotionalTone: string;
	emotionalDistance: number;
	summary: string;
	/** 模型给出的日记互动原句；仅作辅助，最终仍以本地正文校验为准 */
	evidence?: string;
}

const EMOTION_TONES: Record<string, EmotionCategory> = {
	joy: 'joy',
	sadness: 'sadness',
	anger: 'anger',
	fear: 'fear',
	surprise: 'surprise',
	disgust: 'disgust',
	calm: 'calm',
	anxiety: 'anxiety',
	hope: 'hope',
	disappointment: 'disappointment',
	complex: 'complex',
	exhaustion: 'exhaustion',
	neutral: 'neutral',
};

interface AIEmotion {
	date: string;
	dominantEmotion: string;
	note: string;
	/** 这一天状态的原因：外部事实，可核对 */
	reason?: string;
	/** 触发事件，最多 3 条 */
	triggers?: string[];
	isMilestone: boolean;
	isTurningPoint: boolean;
}

interface AIPattern {
	title: string;
	description: string;
	evidence: string;
	category: string;
}

interface AIDiscipline {
	instruction: string;
	status: string;
	insight: string;
}

interface AIQuestion {
	pattern: string;
	question: string;
	relatedDimension: string;
}

interface AIMilestone {
	date: string;
	title: string;
	description: string;
	icon: string;
}

interface AITurningPoint {
	date: string;
	title: string;
	before: string;
	after: string;
	evidence: string;
}

async function analyzeBatch(
	apiKey: string,
	batch: Array<{ date: string; content: string }>,
	batchIndex: number,
	totalBatches: number,
): Promise<AIMergedResult> {
	const systemPrompt = `你是一个温柔而有洞察力的日记画像分析系统。你分析用户的日记原文，提取深层的心理画像。

请从日记中提取以下信息，以纯 JSON 格式返回。
人称要求：所有分析必须用第二人称"你"来称呼用户，用第一人称"我"来称呼系统。比如"你面对压力时..."而不是"用户/ta面对压力时..."。这是你和用户的直接对话。（不要包含 markdown 代码块标记，只返回 JSON 对象）：

{
  "relationships": [
    { "name": "人名或稳定称呼", "totalMentions": 数字, "emotionalTone": "joy/sadness/anger/fear/calm/anxiety/hope/disappointment/complex", "emotionalDistance": 0-1的数字(0亲密1疏远), "summary": "你们关系的简短描述（30字内）", "evidence": "日记中你与ta真实互动的原句（20字内）" }
  ],
  "emotions": [
    { "date": "日期", "dominantEmotion": "joy/sadness/anger/fear/calm/anxiety/hope/disappointment/complex", "note": "温柔的情绪解读（30字内）", "reason": "这一天为什么是这个状态（40字内，见下方要求）", "triggers": ["触发这件事的具体事件，最多3条，每条15字内"], "isMilestone": true/false, "isTurningPoint": true/false }
  ],
  "patterns": [
    { "title": "模式名称", "description": "具体描述（50字内）", "evidence": "数据证据", "category": "stress_response/conflict_style/work_habit/social_pattern/other" }
  ],
  "disciplines": [
    { "instruction": "自我规训指令文本", "status": "persisting/repeated_unexecuted/internalized", "insight": "洞察（30字内）" }
  ],
  "questions": [
    { "pattern": "发现的模式", "question": "温柔的提问", "relatedDimension": "relationship/emotion/discipline/pattern" }
  ],
  "milestones": [
    { "date": "日期", "title": "里程碑标题", "description": "描述（30字内）", "icon": "emoji" }
  ],
  "turningPoints": [
    { "date": "日期", "title": "转折描述", "before": "之前状态", "after": "之后状态", "evidence": "是什么导致了这次转变（40字内，写清触发它的具体事）" }
  ],
  "personMentions": [
    {
      "date": "YYYY-MM-DD（对应本批某一篇日记的日期）",
      "surface": "该篇日记里逐字出现过的人物姓名或称呼（如小雅、王强、代哥）",
      "kind": "name/alias/role",
      "evidence": "包含这个称呼与真实互动的原文原句（必须逐字摘自该篇日记，不要改写，60字内）",
      "interaction": "具体现实互动事实（如一起吃饭并聊到换工作，20字内）",
      "identityClues": {
        "relation": "与作者的关系（如高中同学/同事/邻居；没有就留空字符串）",
        "affiliation": "原文能支持的共同学校、单位、城市等背景（没有就留空字符串）",
        "traits": ["稳定、可核对的辨识线索（如专业、宠物、住址片区；没有就空数组）"],
        "gender": "male/female/unknown"
      },
      "references": [
        { "pronoun": "该篇里出现的代词（她/他/他们等）", "resolvesTo": ["该代词在本篇内可能指代的称呼，可能多人就都列出"], "evidence": "包含该代词的原文短句（逐字摘录）" }
      ]
    }
  ]
}

分析原则：
- 人物关系只收录日记作者（你）在现实生活中真实有互动的人，必须能指出日记里的互动证据（对话、见面、吃饭、同行、通话、消息、帮助、照顾、陪伴、共同活动、情感互动等）：
  · 保留真实中文姓名（如"王强"）、昵称/称呼（如"代哥""娟娟""小美"）、亲属称谓（如"妈妈""姐姐"）以及有现实互动证据的别名。
  · 严格排除：地名（如北京、西湖）、机构/组织（如公司、医院、学校、项目组）、产品/技术词（如 DeepSeek、Obsidian、代码、API）、活动/事件（如读书会、生日派对、旅行）、一般名词/抽象概念（如工作、情绪、关系、时间）、历史人物、影视/小说/动漫/游戏角色、公众人物/明星、网友，以及没有具体姓名或稳定称呼的泛称（如"朋友""同事""老师"，除非是"王老师""李姐"这类具体称呼）。
  · 只在书中、电影、电视剧、动漫、游戏、历史、梦里或想象中出现的人物不算，即使有对话描写也不要收录。
  · 不要仅凭文章主题、地点或产品名称推断关系；不确定是否为现实中互动的人时，宁可不收录。relationships 只输出确有现实互动证据的人；没有则返回空数组。
- 情绪判断：不只看情绪词，要看整篇日记的基调和弦外之音
- **reason 字段最重要**：用户想看的是"状态为什么变成这样"，不是"状态是什么"。
  · 写外部原因：谁说了什么、发生了什么、身体怎么了。例："他说这周想待宿舍，你等了三天没消息"。
  · 不要写成情绪的同义反复。反例："因为他冷淡所以焦虑"（等于没说），正例："他周五起没回消息，你反复看手机"。
  · 如果这一天和前一天状态一样，reason 就写维持这个状态的原因，不要留空。
  · note 写感受（温柔的一句），reason 写事实（可核对的因果），两者不要重叠。
- 人物线索（personMentions）：每篇日记各自独立提取，只依据本批提供的日记原文，不参考也不推测本批之外的人或历史档案：
  · surface 必须是该篇原文里逐字出现的称呼；evidence 必须逐字摘自该篇日记正文，不能改写、概括或编造；没有现实互动证据就不要输出。
  · interaction 写现实互动事实（见面、对话、消息、同行、帮助、陪伴、共同活动等）。
  · 篇内指代写入 references：同一代词在本篇可能指代多人时，把可能的人全列进 resolvesTo；不要把代词当人名输出，也不要给代词起名字。
  · identityClues 只写原文能支持的稳定线索（关系、共同学校/单位、稳定特征）；不确定就留空；性别未知写 unknown。
  · 不要输出 confidence、score、频率或排序；是否同一个人由本地档案与用户确认决定，不要在本批内跨篇合并人物。
- 模式发现：关注重复出现的行为模式、思维习惯、应对方式
- 里程碑：真正重要的事件节点，如"开始读书""失眠结束""关系转折"
- 提问要有深度，像深夜书桌旁的朋友在跟你聊天，温柔但不迎合
- 只分析这些日记中实际出现的内容，不要编造
- 中文`;

	const userPrompt = `请分析以下日记（第${batchIndex + 1}/${totalBatches}批）：

${batch.map(e => `--- ${e.date.slice(0, 10)} ---
${e.content}
`).join('\n')}

请返回完整的 JSON 分析结果。`;

	const result = await callDeepSeek(apiKey, systemPrompt, userPrompt, MAX_OUTPUT_TOKENS);
	return parseAIResult(result);
}

function parseAIResult(text: string): AIMergedResult {
	// 清理可能的 markdown 代码块标记
	let cleaned = text
		.replace(/```json\s*/gi, '')
		.replace(/```\s*/g, '')
		.trim();

	// 找到第一个 { 和最后一个 }
	const start = cleaned.indexOf('{');
	const end = cleaned.lastIndexOf('}');
	if (start >= 0 && end > start) {
		cleaned = cleaned.slice(start, end + 1);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(cleaned);
	} catch {
		throw new Error('AI 返回的 JSON 无法解析');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('AI 返回的 JSON 不是对象');
	}
	const candidate = parsed as Partial<AIMergedResult>;
	const hasAnalysisArray = ([
		'relationships',
		'emotions',
		'patterns',
		'disciplines',
		'questions',
		'milestones',
		'turningPoints',
		'personMentions',
	] as const).some((key) => Array.isArray(candidate[key]));
	if (!hasAnalysisArray) {
		throw new Error('AI 返回的 JSON 缺少分析字段');
	}
	return candidate as AIMergedResult;
}

function mergeResults(target: AIMergedResult, source: AIMergedResult): void {
	target.relationships.push(...(Array.isArray(source.relationships) ? source.relationships : []));
	target.emotions.push(...(Array.isArray(source.emotions) ? source.emotions : []));
	target.patterns.push(...(Array.isArray(source.patterns) ? source.patterns : []));
	target.disciplines.push(...(Array.isArray(source.disciplines) ? source.disciplines : []));
	target.questions.push(...(Array.isArray(source.questions) ? source.questions : []));
	target.milestones.push(...(Array.isArray(source.milestones) ? source.milestones : []));
	target.turningPoints.push(...(Array.isArray(source.turningPoints) ? source.turningPoints : []));
	if (Array.isArray(source.personMentions)) target.personMentions.push(...source.personMentions);
}

// ---- 将 AI 结果应用到 PluginData ----

/**
 * 只保留日期部分（YYYY-MM-DD）。
 * 日记条目的 date 带时间（"2026-11-26 01:13:09"），而模型几乎总会返回纯日期
 * （"2026-11-26"）。如果不做归一化，e.date === aiEmotion.date 永远不成立，
 * 情绪/里程碑/转折点会整批丢失。所有跨来源的日期比较都必须走这里。
 */
function dayOf(date?: string): string {
	return (date || '').slice(0, 10);
}

export function applyAIAnalysis(
	data: PluginData,
	result: AIMergedResult,
	targetPaths?: string[],
): PluginData {
	// 本次参与分析的日记范围：只更新它们对应的画像，其余原样保留
	const targetSet = targetPaths && targetPaths.length > 0 ? new Set(targetPaths) : null;
	const targetEntries = targetSet
		? data.entries.filter(e => targetSet.has(e.path))
		: data.entries;
	const now = new Date().toISOString();

	// ---- 关系网络（先清理旧缓存，再只并入通过本地正文校验的人）----
	const protectedNames = getProtectedIdentityNames(data.identity);
	const prevPeople = sanitizePeopleMap(data.relationshipMap?.people || {}, data.entries, data.corrections, protectedNames);
	const people: Record<string, PersonProfile> = { ...prevPeople };
	const evidenceEntries = targetSet ? targetEntries : data.entries;
	for (const r of result.relationships || []) {
		if (!r || typeof r.name !== 'string') continue;
		const name = normalizePersonName(r.name);
		if (!name || !isLikelyPersonName(name)) continue;
		if (name.length < 2 && !isKinshipName(name)) continue;
		// AI 返回的名字必须在本次分析的真实正文里有互动证据，否则不收录
		if (!evidenceEntries.some((entry) => hasInteractionEvidence(entry.content || '', name))) continue;

		const prev = people[name];
		const evidenceMentions = collectEvidenceMentions(data.entries, name);
		const prevMentions = prev?.mentions || [];
		const mergedMentions = prevMentions.map((m) => ({ ...m }));
		const seenDates = new Set(mergedMentions.map((m) => m.date));
		for (const mention of evidenceMentions) {
			if (seenDates.has(mention.date)) continue;
			seenDates.add(mention.date);
			mergedMentions.push(mention);
		}
		mergedMentions.sort((a, b) => a.date.localeCompare(b.date));

		const dates = mergedMentions.map((m) => m.date).filter(Boolean).sort();
		const fallbackFirst = dayOf(data.entries[0]?.date) || dayOf(targetEntries[0]?.date);
		const fallbackLast = dayOf(targetEntries[targetEntries.length - 1]?.date) || dayOf(data.entries[data.entries.length - 1]?.date);
		const firstMention = prev?.firstMention || dates[0] || fallbackFirst;
		const lastMention = dates[dates.length - 1] || prev?.lastMention || fallbackLast;
		const tone: EmotionCategory = typeof r.emotionalTone === 'string' && EMOTION_TONES[r.emotionalTone]
			? EMOTION_TONES[r.emotionalTone]!
			: (prev?.emotionalTone || 'calm');
		const aiDistance = typeof r.emotionalDistance === 'number' && Number.isFinite(r.emotionalDistance)
			? Math.max(0, Math.min(1, r.emotionalDistance))
			: null;
		const weeklyFrequency = computeWeeklyFrequency(name, data.entries);
		people[name] = {
			name,
			firstMention,
			lastMention,
			// 提及次数以实际正文证据为准，避免模型反复分析时累加出假数据
			totalMentions: Math.max(mergedMentions.length, prev?.totalMentions || 0, 1),
			weeklyFrequency: weeklyFrequency.length > 0 ? weeklyFrequency : (prev?.weeklyFrequency || []),
			emotionalTone: tone,
			emotionalDistance: aiDistance ?? prev?.emotionalDistance ?? 0.5,
			mentions: mergedMentions,
		};
	}
	data.relationshipMap = {
		people: sanitizePeopleMap(people, data.entries, data.corrections, protectedNames),
		lastUpdated: now,
	};

	// ---- 情绪时间线（按天合并）----
	// 以「天」为 key，避免同一天出现 "YYYY-MM-DD" 和 "YYYY-MM-DD hh:mm:ss" 两条重复记录
	const prevTimeline = data.emotionalTimeline?.entries || [];
	const byDate = new Map<string, TimelineEntry>();
	for (const e of prevTimeline) byDate.set(dayOf(e.date), e);

	// 模型返回的情绪按天索引，一次查找搞定
	const aiEmotionByDay = new Map<string, AIEmotion>();
	for (const ae of result.emotions) {
		const k = dayOf(ae.date);
		if (k && !aiEmotionByDay.has(k)) aiEmotionByDay.set(k, ae);
	}

	for (const diary of targetEntries) {
		const key = dayOf(diary.date);
		const aiEmotion = aiEmotionByDay.get(key);
		// 这篇没拿到 AI 情绪结果时，保留原有情绪，不要退化成"平静"
		if (!aiEmotion) continue;
		const prev = byDate.get(key);
		// 触发事件：模型这次没给就沿用上次的，别把已有信息洗掉
		const triggers = Array.isArray(aiEmotion.triggers)
			? aiEmotion.triggers.map(t => String(t).trim()).filter(Boolean).slice(0, 3)
			: prev?.triggerEvents || [];
		byDate.set(key, {
			date: prev?.date || diary.date,
			dominantEmotion: (aiEmotion.dominantEmotion || 'calm') as EmotionCategory,
			emotionDistribution: { [aiEmotion.dominantEmotion || 'calm']: 1 } as Record<EmotionCategory, number>,
			triggerEvents: triggers,
			diaryExcerpt: diary.content.slice(0, 80),
			systemNote: aiEmotion.note || prev?.systemNote || '',
			// 原因：这次没给就保留上一次的，避免增量分析把旧原因清成空
			reason: (aiEmotion.reason || '').trim() || prev?.reason,
			type: aiEmotion.isTurningPoint ? 'turning_point' : aiEmotion.isMilestone ? 'milestone' : 'normal',
			evidence: prev?.evidence || '',
		});
	}
	const timelineEntries = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

	// 里程碑与转折点：同一天只保留一条。
	// 模型每批都会用不同措辞描述同一个事件（「恢复看书」/「恢复读书」），
	// 只按标题严格相等去重是拦不住的；而「同一天」本身就是很强的同一事件信号，
	// 所以按天收敛，保留先写入的那条，保证反复刷新结果不漂移。
	const mergeDated = <T extends { date: string; title: string }>(prev: T[], incoming: T[]): T[] => {
		const out = [...prev];
		const seenDay = new Map<string, number>();
		out.forEach((item, i) => {
			const d = dayOf(item.date);
			if (!seenDay.has(d)) seenDay.set(d, i);
		});
		for (const item of incoming) {
			const day = dayOf(item.date);
			if (!day) continue;
			if (seenDay.has(day)) continue; // 这一天已经有里程碑/转折点了
			seenDay.set(day, out.length);
			out.push({ ...item, date: day });
		}
		return out.sort((a, b) => a.date.localeCompare(b.date));
	};

	const turningPoints: TurningPoint[] = mergeDated(
		data.emotionalTimeline?.turningPoints || [],
		result.turningPoints.map(tp => ({
			date: tp.date,
			title: tp.title,
			before: tp.before,
			after: tp.after,
			evidence: tp.evidence,
		})),
	);

	const milestones = mergeDated(
		data.emotionalTimeline?.milestones || [],
		result.milestones.map(ms => ({
			date: ms.date,
			title: ms.title,
			description: ms.description,
			icon: ms.icon || '🏔',
		})),
	);

	data.emotionalTimeline = { entries: timelineEntries, milestones, turningPoints };
	// 记录这一轮用的口径版本，下次启动据此判断要不要重算
	data.analysisVersion = ANALYSIS_VERSION;

	// ---- 行为模式（标题相似即视为同一模式，合并而不是追加）----
	const patterns = [...(data.patterns || [])];
	for (const p of result.patterns) {
		const normNew = normalizeForCompare(p.title || '');
		if (!normNew) continue;
		// 先按标准化后的标题找完全相同的，再退一步按相似度找
		let idx = patterns.findIndex(x => normalizeForCompare(x.title) === normNew);
		if (idx < 0) {
			idx = patterns.findIndex(x => similarity(normalizeForCompare(x.title), normNew) >= TITLE_SIMILAR_THRESHOLD);
		}
		const item: BehaviorPattern = {
			id: idx >= 0 ? patterns[idx]!.id : `ai-pattern-${stableInsightId({ pattern: p.title, question: p.description, relatedDimension: 'pattern' }).slice(3)}`,
			title: idx >= 0 ? patterns[idx]!.title : p.title,
			description: p.description,
			evidence: p.evidence || '',
			detectedAt: idx >= 0 ? patterns[idx]!.detectedAt : now,
			category: (p.category || 'other') as BehaviorPattern['category'],
			// 不在合并时递增：只要模型每次都报同一个模式，次数就会无限增长，
			// 变成"出现 8 次"这种假数据，排序也会跟着漂移。
			// 保持首次检出时的值，排序结果就稳定了。
			occurrences: idx >= 0 ? patterns[idx]!.occurrences : 1,
		};
		if (idx >= 0) patterns[idx] = item;
		else patterns.push(item);
	}
	// 上限：按出现次数与最近检测时间排序，只留最典型的若干条
	data.patterns = patterns
		.sort((a, b) => (b.occurrences - a.occurrences) || b.detectedAt.localeCompare(a.detectedAt))
		.slice(0, MAX_PATTERNS);

	// ---- 自我规训（按指令文本合并）----
	const disciplines = [...(data.selfDisciplineItems || [])];
	for (const d of result.disciplines) {
		const norm = normalizeForCompare(d.instruction || '');
		if (!norm) continue;
		// 先找完全相同，再按相似度找（"不要猜测" 与 "别去猜" 应归为同一条）
		let idx = disciplines.findIndex(x => normalizeForCompare(x.instruction) === norm);
		if (idx < 0) {
			idx = disciplines.findIndex(x => similarity(normalizeForCompare(x.instruction), norm) >= TITLE_SIMILAR_THRESHOLD);
		}
		if (idx >= 0) {
			const prev = disciplines[idx]!;
			disciplines[idx] = {
				...prev,
				status: (d.status || prev.status) as DisciplineStatus,
				// 与模式同理：反复分析同一条指令不该让"提及次数"一直涨
				totalMentions: prev.totalMentions,
				insight: d.insight || prev.insight,
			};
		} else {
			disciplines.push({
				instruction: d.instruction,
				status: (d.status || 'persisting') as DisciplineStatus,
				firstMention: dayOf(targetEntries[0]?.date),
				lastMention: dayOf(targetEntries[targetEntries.length - 1]?.date),
				totalMentions: 1,
				weeklyExecution: [] as WeeklyExecution[],
				insight: d.insight || '',
			});
		}
	}
	// 同上：措辞不同的相似指令会不断堆叠，这里按提及次数收敛到最典型的若干条
	data.selfDisciplineItems = disciplines
		.sort((a, b) => (b.totalMentions - a.totalMentions) || (b.lastMention || '').localeCompare(a.lastMention || ''))
		.slice(0, MAX_DISCIPLINES);

	// ---- 洞察提问 ----
	// 注意：这里必须合并而不是替换。AI 每次措辞都不同，若直接覆盖，
	// 用户此前读过、纠正过的问题就会凭空消失，且同一条洞察会反复以新 id 出现。
	const incoming: InsightQuestion[] = result.questions.map(q => ({
		id: '',
		pattern: q.pattern,
		question: q.question,
		relatedDimension: (q.relatedDimension || 'pattern') as InsightQuestion['relatedDimension'],
		createdAt: now,
		acknowledged: false,
	}));
	const normalized = incoming.map(q => ({ ...q, id: stableInsightId(q) }));
	data.insightQuestions = mergeInsightQuestions(data.insightQuestions, normalized);

	return data;
}
