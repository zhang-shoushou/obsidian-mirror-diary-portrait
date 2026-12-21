// ============================================================
// 镜像 · 日记画像系统 — 核心数据类型
// ============================================================

/** 日记条目的解析结果 */
export interface DiaryEntry {
	path: string;
	filename: string;
	date: string;           // YYYY-MM-DD
	tags: string[];
	content: string;
	frontmatter: Record<string, unknown>;
	wordCount: number;
	emotionWords: EmotionWord[];
	mentionedNames: string[];
	selfDisciplineInstructions: SelfDisciplineMention[];
	/** 正文指纹，用于判断这篇日记是否变更（增量分析依据） */
	contentHash?: string;
	/** 这篇日记最后一次被送去分析的时间 */
	analyzedAt?: string;
}

/** 情绪词检测结果 */
export interface EmotionWord {
	word: string;
	category: EmotionCategory;
	confidence: number;
}

export type EmotionCategory =
	| 'joy'
	| 'sadness'
	| 'anger'
	| 'fear'
	| 'surprise'
	| 'disgust'
	| 'calm'
	| 'anxiety'
	| 'hope'
	| 'disappointment'
	| 'complex'
	| 'exhaustion'
	| 'neutral';

/** 自我规训指令的提及 */
export interface SelfDisciplineMention {
	instruction: string;   // 规训文本，如"不要急着给答案"
	date: string;
	context: string;       // 周围上下文
}

// ---- 关系网络 ----

export interface RelationshipMap {
	people: Record<string, PersonProfile>;
	lastUpdated: string;
}

export interface PersonProfile {
	name: string;
	firstMention: string;
	lastMention: string;
	totalMentions: number;
	weeklyFrequency: FrequencyRecord[];
	emotionalTone: EmotionCategory;
	emotionalDistance: number;  // 0=亲密, 1=疏远
	mentions: PersonMention[];
}

export interface PersonMention {
	date: string;
	context: string;
	emotionAtTime: EmotionCategory;
}

export interface FrequencyRecord {
	week: string;   // YYYY-Www
	count: number;
}

// ---- 情绪时间线 ----

export interface EmotionalTimeline {
	entries: TimelineEntry[];
	milestones: Milestone[];
	turningPoints: TurningPoint[];
}

export interface TimelineEntry {
	date: string;
	dominantEmotion: EmotionCategory;
	emotionDistribution: Record<EmotionCategory, number>;
	triggerEvents: string[];
	diaryExcerpt: string;
	systemNote: string;
	type: 'normal' | 'milestone' | 'turning_point';
	evidence: string;
	/** 这一天为什么是这个状态：谁做了什么、发生了什么事。写事实，不写感受 */
	reason?: string;
	/** 与前一天相比情绪是否发生了变化（渲染时算，不入库） */
	changedFrom?: EmotionCategory;
}

export interface Milestone {
	date: string;
	title: string;
	description: string;
	icon: string;  // emoji
}

export interface TurningPoint {
	date: string;
	title: string;
	before: string;
	after: string;
	evidence: string;
}

// ---- 行为模式 ----

export interface BehaviorPattern {
	id: string;
	title: string;
	description: string;
	evidence: string;
	detectedAt: string;
	category: 'stress_response' | 'conflict_style' | 'work_habit' | 'social_pattern' | 'other';
	occurrences: number;
}

// ---- 自我规训 ----

export type DisciplineStatus = 'persisting' | 'repeated_unexecuted' | 'internalized';

export interface SelfDisciplineItem {
	instruction: string;
	status: DisciplineStatus;
	firstMention: string;
	lastMention: string;
	totalMentions: number;
	weeklyExecution: WeeklyExecution[];
	insight?: string;
	evidence?: string;
}

export interface WeeklyExecution {
	week: string;
	executionRate: number;  // 0-100
}

// ---- 画像主动提问 ----

export interface InsightQuestion {
	id: string;
	pattern: string;
	question: string;
	relatedDimension: 'relationship' | 'emotion' | 'discipline' | 'pattern';
	createdAt: string;
	acknowledged: boolean;
	/** 最近一次被分析命中的时间；用于判断洞察是否仍然成立 */
	lastSeenAt?: string;
	/** 被分析命中的次数 */
	timesSeen?: number;
	/** 连续未命中的次数；达到阈值才归档，避免 AI 措辞波动导致洞察频繁消失 */
	missCount?: number;
	/** active=当前成立；resolved=最近一次分析已不再出现（保留为历史，不删除） */
	status?: 'active' | 'resolved';
	resolvedAt?: string;
	/** 用户自己补的说明，跨刷新保留 */
	userNote?: string;
}

// ---- 纠正记录 ----

export interface CorrectionRecord {
	id: string;
	originalInference: string;
	userCorrection: string;
	timestamp: string;
	dimension: string;
}

// ---- 图像快照 ----

export interface PortraitSnapshot {
	timestamp: string;
	relationshipMap: RelationshipMap;
	emotionalTimeline: EmotionalTimeline;
	patterns: BehaviorPattern[];
	selfDisciplineItems: SelfDisciplineItem[];
	insightQuestions: InsightQuestion[];
}

// ---- 人物身份与跨篇消歧（本地档案） ----

export type IdentityResolution = 'match' | 'new' | 'uncertain' | 'ambiguous';

export type IdentityCaseStatus = 'pending' | 'confirmed' | 'uncertain';

export type IdentityMentionKind = 'name' | 'alias' | 'role' | 'pronoun';

export interface IdentityClues {
	/** 与作者的关系，如“高中同学”“同事” */
	relation?: string;
	/** 可核对的共同学校/单位/城市等背景 */
	affiliation?: string;
	/** 稳定、可核对的辨识线索 */
	traits?: string[];
	/** 仅用于发现线索冲突，绝不单独决定是否同一个人 */
	gender?: 'male' | 'female';
}

export interface ExtractedReference {
	pronoun: string;
	resolvesTo: string[];
	evidence: string;
}

export interface ExtractedPersonMention {
	surface: string;
	kind: Exclude<IdentityMentionKind, 'pronoun'>;
	/** 日记原文中的逐字证据 */
	evidence: string;
	interaction: string;
	clues: IdentityClues;
	references: ExtractedReference[];
}

export interface EntryPersonExtraction {
	entryPath: string;
	entryHash: string;
	date: string;
	updatedAt: string;
	mentions: ExtractedPersonMention[];
	references: ExtractedReference[];
}

export interface ConfirmedAlias {
	name: string;
	confirmedAt: string;
	sourceDate?: string;
}

export interface IdentityEvent {
	id: string;
	personId: string;
	entryPath: string;
	entryHash: string;
	date: string;
	summary: string;
	evidence: string;
	clues: IdentityClues;
	source: 'ai' | 'local' | 'user';
	basis: 'confirmed_alias' | 'user_confirm' | 'user_other' | 'user_new';
	createdAt: string;
}

export interface LocalPerson {
	id: string;
	name: string;
	origin: 'legacy' | 'user';
	/** 只保存人类确认过的姓名/称呼；代词永远不会写入 */
	aliases: ConfirmedAlias[];
	/** 带来源日期与原文证据的事件历史 */
	events: IdentityEvent[];
	/** 对应旧关系表里的 profile key（同名多人物时不复用同一个 profile） */
	profileKey?: string;
	createdAt: string;
	updatedAt: string;
}

export interface IdentityCandidate {
	personId: string;
	name: string;
	basis: 'confirmed_alias' | 'name' | 'clues';
	reasons: string[];
	conflict: boolean;
	conflictReasons: string[];
	matchedClues?: string[];
}

export interface PendingIdentityCase {
	id: string;
	entryPath: string;
	entryHash: string;
	date: string;
	surface: string;
	kind: IdentityMentionKind;
	isPronoun: boolean;
	evidence: string;
	interaction: string;
	clues: IdentityClues;
	references: ExtractedReference[];
	resolution: IdentityResolution;
	reasons: string[];
	candidates: IdentityCandidate[];
	status: IdentityCaseStatus;
	decidedBy?: 'auto' | 'user';
	decidedAt?: string;
	chosenPersonId?: string;
	chosenPersonName?: string;
}

export interface IdentityState {
	version: number;
	people: Record<string, LocalPerson>;
	entries: Record<string, EntryPersonExtraction>;
	cases: PendingIdentityCase[];
	lastUpdated: string;
}

export type IdentityDecision =
	| { caseId: string; action: 'confirm'; personId?: string }
	| { caseId: string; action: 'other'; personId: string }
	| { caseId: string; action: 'new' }
	| { caseId: string; action: 'uncertain' };

// ---- 存储结构 ----

export interface PluginData {
	entries: DiaryEntry[];
	relationshipMap: RelationshipMap;
	emotionalTimeline: EmotionalTimeline;
	patterns: BehaviorPattern[];
	selfDisciplineItems: SelfDisciplineItem[];
	insightQuestions: InsightQuestion[];
	corrections: CorrectionRecord[];
	milestones: Milestone[];
	turningPoints: TurningPoint[];
	snapshots: PortraitSnapshot[];
	lastAnalyzedPath: string;
	/** 分析口径版本号。字段结构变化时递增，触发一次全量重算 */
	analysisVersion?: number;
	/** 本地人物身份档案；旧缓存没有此字段时会在加载时就地迁移 */
	identity?: IdentityState;
}

// ---- 情绪 / 规训文案 ----

export const EMOTION_LABELS: Record<EmotionCategory, string> = {
	joy: '喜悦',
	sadness: '悲伤',
	anger: '愤怒',
	fear: '恐惧',
	surprise: '惊讶',
	disgust: '厌恶',
	calm: '平静',
	anxiety: '焦虑',
	hope: '期待',
	disappointment: '失望',
	complex: '复杂',
	exhaustion: '疲惫',
	neutral: '未识别',
};

export const DISCIPLINE_LABELS: Record<DisciplineStatus, string> = {
	persisting: '坚持中',
	repeated_unexecuted: '反复出现但未执行',
	internalized: '已内化',
};
