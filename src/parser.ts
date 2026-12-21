// ============================================================
// 镜像 · 日记画像系统 — 日记解析器
// ============================================================

import { TFile } from 'obsidian';
import type {
	DiaryEntry,
	EmotionWord,
	EmotionCategory,
	SelfDisciplineMention,
} from './types';
import { extractInteractionNames } from './people';

// ---- 情绪词库 ----

const EMOTION_DICT: Record<EmotionCategory, string[]> = {
	joy: ['开心', '快乐', '高兴', '兴奋', '欢欣', '喜悦', '愉快', '幸福', '舒心', '畅快', '美好', '满足', '充实', '享受', '期待', '向往', '憧憬', '充满希望', '爽', '爽死', '美滋滋', '挺爽', '开心死', '好笑', '有趣', '不错', '挺好', '好耶', '轻松'],
	sadness: ['难过', '伤心', '悲伤', '哭泣', '泪', '忧伤', '低落', '沮丧', '消沉', '黯淡', '沉重', '压抑', '心疼', '遗憾', '惋惜', '怀念', '思念', '孤独', '寂寞', '空虚', '想哭', '难受', '心酸', '委屈', '失落', 'emo'],
	anger: ['愤怒', '生气', '恼火', '烦躁', '不耐烦', '暴躁', '发火', '怨恨', '不满', '想骂人', '憋屈', '窝火', '气愤', '受不了', '忍无可忍', '烦', '烦死', '讨厌', '无语', '气死', '火大', '来气'],
	fear: ['害怕', '恐惧', '担心', '担忧', '焦虑', '紧张', '不安', '忐忑', '恐慌', '畏惧', '退缩', '逃避', '失眠', '噩梦', '心惊', '怕', '慌', '发怵'],
	surprise: ['惊讶', '意外', '震惊', '没想到', '居然', '不敢相信', '突然', '奇迹', '出乎意料', '竟然', '吓一跳'],
	disgust: ['厌恶', '反感', '讨厌', '恶心', '嫌弃', '不屑', '鄙夷', '看不惯'],
	calm: ['平静', '安宁', '宁静', '坦然', '从容', '淡定', '放松', '平和', '安稳', '踏实', '松弛', '自在', '舒坦'],
	anxiety: ['焦虑', '紧张', '不安', '忧虑', '烦躁', '急躁', '坐立不安', '心慌', '着急', '慌乱', '发愁', '愁'],
	hope: ['希望', '期待', '憧憬', '梦想', '相信', '向前看', '会好的', '加油', '努力', '成长', '改变', '尝试', '学习', '进步', '值得', '有盼头'],
	disappointment: ['失望', '失落', '灰心', '泄气', '绝望', '放弃', '算了', '无望', '不如意', '不顺', '没意思', '无奈', '白费'],
	complex: ['矛盾', '纠结', '说不清', '复杂', '又爱又恨', '百感交集', '五味杂陈', '哭笑不得', '又想又不想'],
	// 口语里高频出现、但既不属喜怒也不属平静的疲惫感
	exhaustion: ['累', '疲惫', '心累', '好累', '太累', '乏', '没力气', '撑不住', '熬', '加班', '困'],
	// 中性：没有检出任何情绪词时的兜底，与「平静」区分开
	neutral: [],
};

// ---- 自我规训指令模式 ----
const DISCIPLINE_PATTERNS = [
	// "不要XXX" - 但排除后面跟着技术/工作类术语
	/不要(?:急着|再|总是|一直|轻易|随便|过度|太|这么)[^，。；！？\n]{2,25}/g,
	// "别XXX" - 排除"别人/别名/别称/别急"等
	/别(?:想|说|怕|慌|急)[^，。；！？\n]{2,20}/g,
	// "不能再XXX"
	/不能再[^，。；！？\n]{2,25}/g,
	// "要XXX才行"
	/要[^，。；！？\n]{2,25}才行/g,
	// "提醒自己XXX"
	/提醒自己[^，。；！？\n]{2,30}/g,
	// "该XXX了" - 自我催促
	/该[^，。；！？\n]{2,25}了/g,
	// "要XXX"
	/要(?:学会|记得|注意|坚持|改掉|克制|控制|管理)[^，。；！？\n]{2,20}/g,
	// "不能XXX"
	/不能(?:再|继续|这样|老是)[^，。；！？\n]{2,20}/g,
];

// ---- 解析函数 ----

/** 轻量文本指纹（djb2），用于判断日记是否变更，无需引入额外依赖 */
export function hashContent(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) {
		hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
	}
	return (hash >>> 0).toString(36) + '-' + text.length.toString(36);
}

export function parseDiaryEntry(file: TFile, content: string): DiaryEntry {
	const frontmatter = extractFrontmatter(content);
	const bodyOnly = stripFrontmatter(content);

	const date = extractDate(file, frontmatter);
	const tags = extractTags(frontmatter, bodyOnly);
	const emotionWords = detectEmotions(bodyOnly);
	const mentionedNames = extractInteractionNames(bodyOnly);
	const selfDisciplineInstructions = detectSelfDiscipline(bodyOnly, date);

	return {
		path: file.path,
		filename: file.basename,
		date,
		tags,
		content: bodyOnly,
		frontmatter,
		wordCount: bodyOnly.length,
		emotionWords,
		mentionedNames,
		selfDisciplineInstructions,
		contentHash: hashContent(bodyOnly),
	};
}

type Frontmatter = Record<string, string | string[]>;

function extractFrontmatter(content: string): Frontmatter {
	const match = content.match(/^---\n([\s\S]*?)\n---/);
	if (!match) return {};

	const fm: Frontmatter = {};
	const lines = match[1]!.split('\n');
	for (const line of lines) {
		const kv = line.match(/^(\w[\w-]*):\s*(.*)/);
		if (kv) {
			const key = kv[1]!;
			const raw = (kv[2] || '').trim();
			let value: string | string[] = raw;
			if (raw.startsWith('[') && raw.endsWith(']')) {
				value = raw
					.slice(1, -1)
					.split(',')
					.map((s) => s.trim().replace(/^["']|["']$/g, ''));
			}
			fm[key] = value;
		}
	}
	return fm;
}

export function stripFrontmatter(content: string): string {
	return content.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

function extractDate(file: TFile, fm: Frontmatter): string {
	if (typeof fm.date === 'string' && fm.date) return fm.date;
	if (typeof fm.created === 'string' && fm.created) return fm.created;

	const nameMatch = file.basename.match(/(\d{4}-\d{2}-\d{2})/);
	if (nameMatch) return nameMatch[1]!;

	const pathMatch = file.path.match(/(\d{4}-\d{2}-\d{2})/);
	if (pathMatch) return pathMatch[1]!;

	const mtime = new Date(file.stat.mtime);
	return `${mtime.getFullYear()}-${String(mtime.getMonth() + 1).padStart(2, '0')}-${String(mtime.getDate()).padStart(2, '0')}`;
}

function extractTags(fm: Frontmatter, body: string): string[] {
	const tags = new Set<string>();

	const frontmatterTags = fm.tags;
	if (Array.isArray(frontmatterTags)) {
		for (const t of frontmatterTags) tags.add(t);
	} else if (frontmatterTags) {
		frontmatterTags.split(/[,\s]+/).forEach((t: string) => { if (t) tags.add(t); });
	}

	const inlineMatches = body.match(/#([\w\u4e00-\u9fff-]+)/g);
	if (inlineMatches) {
		for (const m of inlineMatches) tags.add(m.slice(1));
	}

	return [...tags];
}

function detectEmotions(text: string): EmotionWord[] {
	const results: EmotionWord[] = [];

	for (const [category, words] of Object.entries(EMOTION_DICT)) {
		for (const word of words) {
			const count = (text.match(new RegExp(word, 'g')) || []).length;
			if (count > 0) {
				results.push({
					word,
					category: category as EmotionCategory,
					confidence: Math.min(count * 0.3, 1.0),
				});
			}
		}
	}

	return results.sort((a, b) => b.confidence - a.confidence);
}

// ---- 改进版自我规训检测 ----
function detectSelfDiscipline(text: string, date: string): SelfDisciplineMention[] {
	const results: SelfDisciplineMention[] = [];
	const seen = new Set<string>();

	for (const pattern of DISCIPLINE_PATTERNS) {
		const matches = text.match(pattern);
		if (matches) {
			for (const m of matches) {
				const trimmed = m.trim();

				// 去重
				if (seen.has(trimmed)) continue;
				seen.add(trimmed);

				// 过滤：只保留看起来像自我规训的
				if (!isDisciplineLike(trimmed)) continue;

				const idx = text.indexOf(m);
				const contextStart = Math.max(0, idx - 30);
				const contextEnd = Math.min(text.length, idx + m.length + 30);
				const context = text.slice(contextStart, contextEnd).replace(/\n/g, ' ');

				results.push({
					instruction: trimmed,
					date,
					context,
				});
			}
		}
	}

	return results;
}

function isDisciplineLike(text: string): boolean {
	// 过滤明显的非规训内容
	const noisePatterns = [
		/别名/, /别人/, /别称/, /别急/,     // "别"开头的常见非规训
		/别忘了/,                              // 这其实是提醒不是规训
		/不要问/, /不要说/,                     // 对话中的引用
		/不能再等/,                             // 日常表达
		/[A-Za-z]/,                            // 包含英文很可能是技术术语
		/[|/]/,                                // 包含管道符等很可能是代码/配置
		/映射/, /识别/, /文件/, /数据/,        // 技术术语
		/文档/, /配置/, /功能/, /接口/,
		/别名/, /分类/, /类型/, /level/,
	];

	for (const p of noisePatterns) {
		if (p.test(text)) return false;
	}

	// 必须包含常见的自我规训关键词之一
	const positivePatterns = [
		/不要/, /要[学会记得注意坚持改掉克制控制管理]/, /不能再/,
		/提醒自己/, /该[^不]+了/,
	];

	for (const p of positivePatterns) {
		if (p.test(text)) return true;
	}

	return false;
}

// ---- 工具函数 ----

export function getWeekLabel(dateStr: string): string {
	const d = new Date(dateStr);
	if (isNaN(d.getTime())) return '1970-W01';
	const startOfYear = new Date(d.getFullYear(), 0, 1);
	const weekNum = Math.ceil(
		((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7,
	);
	return `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

export function formatDate(dateStr: string): string {
	const d = new Date(dateStr);
	if (isNaN(d.getTime())) return dateStr;
	return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
