// 镜像 · 日记画像系统 — 画像总览 Dashboard
// 默认只呈现一条有依据的回顾，并把查看原文放在最显眼的位置；
// 人物、情绪、时间线、规训、洞察历史与分析管理都收进「更多」或设置。

import { ItemView, WorkspaceLeaf, TFile, Notice } from 'obsidian';
import type { PluginData, EmotionCategory, TimelineEntry, Milestone, TurningPoint, InsightQuestion } from '../types';
import { EMOTION_LABELS, DISCIPLINE_LABELS } from '../types';
import { getTheme, emotionColor, disciplineColor, type ThemeColors } from '../theme';
import { ViewRenderGate } from '../visibility';
import { RELATION_VIEW_TYPE } from './relationship-graph';
import { TIMELINE_VIEW_TYPE } from './emotional-timeline';
import { CHAT_VIEW_TYPE } from './insight-chat';
import { DISCIPLINE_VIEW_TYPE } from './discipline-board';
import { CORRECTION_VIEW_TYPE } from './correction-log';

export const DASHBOARD_VIEW_TYPE = 'mirror-dashboard';

type FocusReview =
	| { kind: 'entry'; entry: TimelineEntry }
	| { kind: 'insight'; q: InsightQuestion };

export class DashboardView extends ItemView {
	data: PluginData;
	private isRefreshing = false;
	private gate = new ViewRenderGate(() => this.containerEl, () => this.render());

	constructor(leaf: WorkspaceLeaf, data: PluginData) {
		super(leaf);
		this.data = data;
	}

	getViewType(): string { return DASHBOARD_VIEW_TYPE; }
	getDisplayText(): string { return '画像总览'; }
	getIcon(): string { return 'layout-dashboard'; }

	updateData(data: PluginData): void {
		this.data = data;
		this.isRefreshing = false;
		this.gate.requestRender();
	}

	async onOpen(): Promise<void> { this.gate.requestRender(); }

	async onClose(): Promise<void> { this.gate.destroy(); }

	private render(): void {
		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		container.empty();
		container.addClass('mirror-scope');
		container.addClass('mirror-dashboard');
		const t = getTheme();
		container.style.cssText = `padding:20px;overflow-y:auto;height:100%;background:${t.bgPrimary};color:${t.textPrimary};`;

		const focus = this.pickFocusReview();
		const focusInsightId = focus?.kind === 'insight' ? focus.q.id : null;

		// 头部：只有一个主入口，其余都收在「更多」
		const header = container.createDiv({ cls: 'mirror-dashboard-header' });
		header.createDiv({ text: '回顾' }).style.cssText = 'font-size:18px;font-weight:700;';

		const moreBtn = header.createEl('button', { text: '更多 ▾' });
		moreBtn.setAttribute('aria-expanded', 'false');
		moreBtn.style.cssText = `background:transparent;border:1px solid ${t.border};color:${t.textSecondary};padding:6px 12px;border-radius:8px;cursor:pointer;font-size:12px;`;

		const more = container.createDiv({ cls: 'mirror-more' });
		more.style.cssText = 'display:none;margin-top:18px;flex-direction:column;gap:16px;';
		let moreRendered = false;
		moreBtn.onclick = () => {
			const open = more.style.display === 'none';
			if (open && !moreRendered) {
				moreRendered = true;
				this.renderMore(more, t, focusInsightId);
			}
			more.style.display = open ? 'flex' : 'none';
			moreBtn.textContent = open ? '收起 ▴' : '更多 ▾';
			moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
		};

		this.renderFocusReview(container, t, focus);
	}

	/** 默认回顾：优先最近一条带原因/依据/原文摘录的日记记录，其次才是待核对洞察。 */
	private pickFocusReview(): FocusReview | null {
		const sorted = [...this.data.emotionalTimeline.entries].sort((a, b) => b.date.localeCompare(a.date));
		for (const entry of sorted) {
			const hasBasis = [entry.reason, entry.evidence, entry.diaryExcerpt]
				.some(value => (value || '').trim().length > 0);
			if (hasBasis) return { kind: 'entry', entry };
		}
		const active = this.activeInsights();
		if (active.length > 0) return { kind: 'insight', q: active[0]! };
		return null;
	}

	private activeInsights(): InsightQuestion[] {
		return this.data.insightQuestions.filter(q => !q.acknowledged && q.status !== 'resolved');
	}

	private renderFocusReview(container: HTMLElement, t: ThemeColors, focus: FocusReview | null): void {
		if (!focus) {
			const card = container.createDiv({ cls: 'mirror-hero' });
			card.style.cssText = `background:${t.bgCard};border:1px solid ${t.border};border-left:3px solid ${t.pine};border-radius:12px;padding:20px;`;
			const empty = card.createDiv({ cls: 'mirror-empty' });
			empty.style.cssText = 'padding:8px 0;';
			const hasEntries = this.data.entries.length > 0 || this.data.emotionalTimeline.entries.length > 0;
			empty.createDiv({ text: hasEntries ? '还没有形成有依据的回顾' : '还没有可回顾的日记' })
				.style.cssText = `font-size:15px;font-weight:600;color:${t.textPrimary};`;
			empty.createDiv({
				text: hasEntries
					? '可以刷新一次分析，或直接打开时间线查看原文记录。'
					: '写下一篇日记后，镜像会从原文里整理出一条有依据的回顾；也可以先分析现有日记。',
			}).style.cssText = `font-size:13px;color:${t.textSecondary};line-height:1.6;margin-top:6px;`;

			const actions = empty.createDiv({ cls: 'mirror-hero-actions' });
			actions.style.cssText = 'justify-content:center;';
			this.createRefreshButton(actions, t);
			this.createEventButton(actions, t, '打开设置', 'mirror:open-settings');
			if (hasEntries) this.createEventButton(actions, t, '打开时间线', 'mirror:open-view', TIMELINE_VIEW_TYPE);
			return;
		}

		if (focus.kind === 'insight') {
			this.renderInsightCard(container, t, focus.q, true);
			return;
		}

		const entry = focus.entry;
		const day = (entry.date || '').slice(0, 10);
		const ec = emotionColor(entry.dominantEmotion, t);
		const card = container.createDiv({ cls: 'mirror-hero' });
		card.style.cssText = `background:${t.bgCard};border:1px solid ${t.border};border-left:3px solid ${t.pine};border-radius:12px;padding:20px;`;

		const meta = card.createDiv();
		meta.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;';
		meta.createSpan({ text: day }).style.cssText = `font-size:12px;color:${t.textSecondary};`;
		const dot = meta.createSpan();
		dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${ec};flex-shrink:0;`;
		meta.createSpan({ text: EMOTION_LABELS[entry.dominantEmotion] || entry.dominantEmotion })
			.style.cssText = `font-size:12px;font-weight:600;color:${ec};`;
		if (entry.type === 'turning_point') {
			meta.createSpan({ text: '转折点' })
				.style.cssText = `font-size:10px;color:${t.berry};background:${t.berry}18;border-radius:8px;padding:1px 6px;`;
		} else if (entry.type === 'milestone') {
			meta.createSpan({ text: '里程碑' })
				.style.cssText = `font-size:10px;color:${t.pine};background:${t.pine}18;border-radius:8px;padding:1px 6px;`;
		}

		if (entry.reason?.trim()) {
			const reasonRow = card.createDiv();
			reasonRow.style.cssText = 'display:flex;gap:6px;align-items:flex-start;';
			reasonRow.createSpan({ text: '因为' }).style.cssText = `font-size:12px;color:${t.pine};flex-shrink:0;padding-top:3px;`;
			reasonRow.createDiv({ text: entry.reason.trim() })
				.style.cssText = `font-size:15px;font-weight:600;line-height:1.65;color:${t.textPrimary};word-break:break-word;`;
		} else if (entry.systemNote?.trim()) {
			card.createDiv({ text: entry.systemNote.trim() })
				.style.cssText = `font-size:15px;font-weight:600;line-height:1.65;color:${t.textPrimary};word-break:break-word;`;
		} else if (entry.evidence?.trim()) {
			card.createDiv({ text: entry.evidence.trim() })
				.style.cssText = `font-size:13px;line-height:1.65;color:${t.textSecondary};word-break:break-word;`;
		}

		const excerpt = (entry.diaryExcerpt || '')
			.replace(/^\s*---\s*$/gm, '')
			.replace(/\n{2,}/g, '\n')
			.trim();
		if (excerpt) {
			const quote = card.createDiv({ cls: 'mirror-excerpt' });
			quote.createDiv({ text: '原文摘录' }).style.cssText = `font-size:11px;color:${t.textMuted};margin-bottom:4px;`;
			quote.createDiv({ text: excerpt });
		}

		const actions = card.createDiv({ cls: 'mirror-hero-actions' });
		const hasDiary = this.data.entries.some(e => (e.date || '').slice(0, 10) === day);
		if (hasDiary) {
			const openBtn = actions.createEl('button', { text: '查看原文' });
			openBtn.style.cssText = this.primaryButtonStyle(t);
			openBtn.onclick = () => { void this.openDiaryOf(day); };
		} else {
			actions.createSpan({ text: '未找到对应的原文文件' })
				.style.cssText = `font-size:12px;color:${t.textSecondary};align-self:center;`;
		}
		const tlBtn = actions.createEl('button', { text: '在时间线里看' });
		tlBtn.style.cssText = this.secondaryButtonStyle(t);
		tlBtn.onclick = () => this.triggerEvent('mirror:open-timeline', { date: day });
	}

	private renderInsightCard(parent: HTMLElement, t: ThemeColors, q: InsightQuestion, hero: boolean): void {
		const card = parent.createDiv({ cls: hero ? 'mirror-hero is-pending' : 'mirror-card' });
		card.style.cssText = hero
			? `background:${t.bgCard};border:1px solid ${t.border};border-left:3px solid ${t.apricot};border-radius:12px;padding:20px;`
			: `background:linear-gradient(135deg,${t.apricot}14,${t.apricot}04);border:1px solid ${t.border};border-left:3px solid ${t.apricot};border-radius:12px;padding:16px;`;

		const hr = card.createDiv();
		hr.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;';
		hr.createSpan({ text: '◈' }).style.cssText = `color:${t.apricot};font-size:16px;`;
		hr.createSpan({ text: '待核对' })
			.style.cssText = `font-size:11px;color:${t.apricot};background:${t.apricot}22;padding:2px 8px;border-radius:10px;`;

		card.createDiv({ text: q.pattern }).style.cssText = `font-size:12px;color:${t.textSecondary};margin-bottom:6px;`;
		card.createDiv({ text: q.question })
			.style.cssText = `font-size:15px;font-weight:600;line-height:1.6;color:${t.textPrimary};margin-bottom:12px;`;

		const actions = card.createDiv({ cls: hero ? 'mirror-hero-actions' : 'mirror-link-row' });
		if (hero) actions.style.cssText = 'margin-top:0;';

		const correctBtn = actions.createEl('button', { text: '不对，不是这样' });
		correctBtn.style.cssText = this.secondaryButtonStyle(t);
		correctBtn.onclick = () => {
			q.acknowledged = true;
			this.triggerEvent('mirror:save-data');
			this.triggerEvent('mirror:open-correction', { original: q.question, dimension: q.relatedDimension });
			this.render();
		};

		const chatBtn = actions.createEl('button', { text: '展开聊聊' });
		chatBtn.style.cssText = this.primaryButtonStyle(t);
		chatBtn.onclick = () => {
			q.acknowledged = true;
			this.triggerEvent('mirror:save-data');
			this.triggerEvent('mirror:open-chat', q);
			this.render();
		};
	}

	private renderMore(parent: HTMLElement, t: ThemeColors, skipInsightId: string | null): void {
		const active = this.activeInsights().filter(q => q.id !== skipInsightId);
		const archived = this.data.insightQuestions
			.filter(q => q.status === 'resolved')
			.sort((a, b) => (b.resolvedAt || '').localeCompare(a.resolvedAt || ''));

		if (active.length > 0 || archived.length > 0) {
			const section = parent.createDiv();
			if (active.length > 0) {
				section.createDiv({ text: `待核对（${active.length}）`, cls: 'mirror-section-title' });
				for (const q of active) this.renderInsightCard(section, t, q, false);
			}
			if (archived.length > 0) this.renderArchivedInsights(section, t, archived);
		}

		const grid = parent.createDiv({ cls: 'mirror-more-grid' });
		this.renderEmotionCard(grid, t);
		this.renderEmotionTagsCard(grid, t);
		this.renderDisciplineCard(grid, t);
		this.renderPatternCard(grid, t);

		const links = parent.createDiv();
		links.createDiv({ text: '更多入口', cls: 'mirror-section-title' });
		const row = links.createDiv({ cls: 'mirror-link-row' });
		this.createEventButton(row, t, '关系网络（人物）', 'mirror:open-view', RELATION_VIEW_TYPE);
		this.createEventButton(row, t, '情绪时间线', 'mirror:open-view', TIMELINE_VIEW_TYPE);
		this.createEventButton(row, t, '自我规训看板', 'mirror:open-view', DISCIPLINE_VIEW_TYPE);
		this.createEventButton(row, t, '与画像对话', 'mirror:open-view', CHAT_VIEW_TYPE);
		this.createEventButton(row, t, '纠正记录', 'mirror:open-view', CORRECTION_VIEW_TYPE);

		const manage = parent.createDiv();
		manage.createDiv({ text: '分析管理', cls: 'mirror-section-title' });
		const manageRow = manage.createDiv({ cls: 'mirror-link-row' });
		this.createRefreshButton(manageRow, t);
		this.createEventButton(manageRow, t, '打开设置', 'mirror:open-settings');
	}

	private renderArchivedInsights(parent: HTMLElement, t: ThemeColors, archived: InsightQuestion[]): void {
		const btn = parent.createEl('button', { text: `历史洞察 ${archived.length} 条（已归档，未删除）▾` });
		btn.style.cssText = `align-self:flex-start;background:transparent;border:none;padding:4px 0;color:${t.textSecondary};font-size:11px;cursor:pointer;margin-top:6px;`;
		const list = parent.createDiv();
		list.style.cssText = 'display:none;margin-top:8px;flex-direction:column;gap:8px;';
		for (const item of archived) {
			const row = list.createDiv();
			row.style.cssText = `border-left:2px solid ${t.border};padding-left:8px;`;
			const meta = [item.pattern, item.resolvedAt ? `归档于 ${item.resolvedAt.slice(0, 10)}` : '']
				.filter(Boolean)
				.join(' · ');
			row.createDiv({ text: meta }).style.cssText = `font-size:10px;color:${t.textSecondary};margin-bottom:2px;`;
			row.createDiv({ text: item.question }).style.cssText = `font-size:12px;color:${t.textSecondary};line-height:1.5;`;
			if (item.userNote) {
				row.createDiv({ text: `你的补充：${item.userNote}` })
					.style.cssText = `font-size:11px;color:${t.apricot};margin-top:2px;`;
			}
		}
		let open = false;
		btn.onclick = () => {
			open = !open;
			list.style.display = open ? 'flex' : 'none';
			btn.textContent = `历史洞察 ${archived.length} 条（已归档，未删除）${open ? '▴' : '▾'}`;
		};
	}

	private createRefreshButton(parent: HTMLElement, t: ThemeColors): void {
		const btn = parent.createEl('button', { text: this.isRefreshing ? '⏳ 分析中...' : '⟳ 立即分析日记' });
		btn.setAttribute('title', '手动增量分析。若已开启 AI 增强并授权云端发送，会把变化日记的正文前 800 字分批发送给 DeepSeek 并消耗额度；否则只在本地分析。');
		btn.disabled = this.isRefreshing;
		btn.style.cssText = this.isRefreshing
			? `background:${t.bgTertiary};color:${t.textSecondary};border:1px solid ${t.border};padding:8px 16px;border-radius:8px;cursor:not-allowed;font-size:13px;`
			: this.primaryButtonStyle(t);
		btn.onclick = () => this.refreshInsights();
	}

	private refreshInsights(): void {
		if (this.isRefreshing) return;
		this.isRefreshing = true;
		this.render();
		this.triggerEvent('mirror:refresh-analysis');
	}

	private createEventButton(parent: HTMLElement, t: ThemeColors, text: string, eventName: string, payload?: unknown): void {
		const btn = parent.createEl('button', { text });
		btn.style.cssText = this.secondaryButtonStyle(t);
		btn.onclick = () => this.triggerEvent(eventName, payload);
	}

	private primaryButtonStyle(t: ThemeColors): string {
		return `background:${t.pine};color:${t.onAccent};border:none;padding:8px 16px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600;`;
	}

	private secondaryButtonStyle(t: ThemeColors): string {
		return `background:transparent;border:1px solid ${t.border};color:${t.textSecondary};padding:8px 16px;border-radius:8px;cursor:pointer;font-size:13px;`;
	}

	private triggerEvent(name: string, payload?: unknown): void {
		const wsAny = this.app.workspace as unknown as { trigger: (name: string, ...args: unknown[]) => void };
		if (payload === undefined) wsAny.trigger(name);
		else wsAny.trigger(name, payload);
	}

	private renderEmotionCard(grid: HTMLElement, t: ThemeColors): void {
		const card = this.createCard(grid, '情绪趋势', t);
		// 横跨整行：柱状图是时间序列，越宽越能看出起伏
		card.style.gridColumn = '1 / -1';
		const entries = this.data.emotionalTimeline.entries;
		if (entries.length === 0) {
			card.createDiv({ text: '还没有足够的日记数据' }).style.cssText = `color:${t.textMuted};font-size:13px;padding:20px;text-align:center;`;
			return;
		}

		const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
		const dayOf = (d?: string): string => (d || '').slice(0, 10);
		const indexOfDay = new Map<string, number>();
		sorted.forEach((e, i) => indexOfDay.set(dayOf(e.date), i));

		// 里程碑 / 转折点按天索引，点开详情时一并显示
		const milestones = this.data.emotionalTimeline.milestones?.length
			? this.data.emotionalTimeline.milestones
			: this.data.milestones;
		const turningPoints = this.data.emotionalTimeline.turningPoints?.length
			? this.data.emotionalTimeline.turningPoints
			: this.data.turningPoints;
		const milestoneOfDay = new Map<string, Milestone>();
		for (const m of milestones) milestoneOfDay.set(dayOf(m.date), m);
		const turningOfDay = new Map<string, TurningPoint>();
		for (const tp of turningPoints) turningOfDay.set(dayOf(tp.date), tp);

		const wrap = card.createDiv();
		wrap.style.cssText = `overflow-x:auto;padding-bottom:4px;`;

		const levelOf = (e: EmotionCategory): number => {
			const map: Record<string, number> = {
				joy: 1, hope: 0.9, calm: 0.72, surprise: 0.6, complex: 0.5, neutral: 0.5,
				exhaustion: 0.35, anxiety: 0.3, disappointment: 0.3,
				sadness: 0.2, fear: 0.2, anger: 0.15, disgust: 0.15,
			};
			return map[e] ?? 0.5;
		};

		const sparkline = wrap.createDiv();
		const gap = entries.length > 100 ? 0 : entries.length > 60 ? 1 : 2;
		const radius = gap === 0 ? '1px' : '2px';
		sparkline.style.cssText = `display:flex;align-items:flex-end;gap:${gap}px;height:96px;width:100%;`;

		const cols: HTMLElement[] = [];
		const bars: HTMLElement[] = [];
		for (const entry of sorted) {
			const day = dayOf(entry.date);
			const ec = emotionColor(entry.dominantEmotion, t);
			const h = Math.round(12 + levelOf(entry.dominantEmotion) * 80);

			const col = sparkline.createDiv();
			col.style.cssText = `flex:1 1 0;min-width:0;height:100%;display:flex;align-items:flex-end;cursor:pointer;border-radius:2px;`;
			const bar = col.createDiv();
			bar.style.cssText = `width:100%;height:${h}px;background:${ec};border-radius:${radius};opacity:0.85;pointer-events:none;`;

			const tip = [day, EMOTION_LABELS[entry.dominantEmotion] || entry.dominantEmotion];
			if (entry.reason) tip.push(`原因：${entry.reason}`);
			if (entry.systemNote) tip.push(`感受：${entry.systemNote}`);
			tip.push('点击查看当天详情');
			col.setAttribute('title', tip.join('\n'));

			cols.push(col);
			bars.push(bar);
		}

		setTimeout(() => { wrap.scrollLeft = wrap.scrollWidth; }, 50);

		const axis = card.createDiv();
		axis.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;font-size:10px;';
		axis.createSpan({ text: dayOf(sorted[0]?.date) }).style.cssText = `color:${t.textMuted};`;
		axis.createSpan({ text: '每柱一天，越高越偏正向 · 点柱子看当天详情' }).style.cssText = `color:${t.textMuted};`;
		axis.createSpan({ text: dayOf(sorted[sorted.length - 1]?.date) }).style.cssText = `color:${t.textMuted};`;

		const detail = card.createDiv();
		detail.style.cssText = 'display:none;';
		let selectedDay: string | null = null;

		const paint = (day: string | null): void => {
			cols.forEach((col, i) => {
				const on = day !== null && dayOf(sorted[i]!.date) === day;
				col.style.background = on ? `${t.pine}2e` : 'transparent';
				const bar = bars[i]!;
				bar.style.opacity = on ? '1' : '0.85';
				bar.style.boxShadow = on ? `0 0 0 1px ${t.pine}` : 'none';
			});
		};

		const collapse = (): void => {
			selectedDay = null;
			detail.empty();
			detail.style.display = 'none';
			paint(null);
		};

		const sustainedOf = (day: string): number => {
			const i = indexOfDay.get(day);
			if (i === undefined) return 1;
			const emo = sorted[i]!.dominantEmotion;
			let lo = i;
			let hi = i;
			while (lo > 0 && sorted[lo - 1]!.dominantEmotion === emo) lo--;
			while (hi < sorted.length - 1 && sorted[hi + 1]!.dominantEmotion === emo) hi++;
			return hi - lo + 1;
		};

		const showDetail = (entry: TimelineEntry): void => {
			const day = dayOf(entry.date);
			if (selectedDay === day) { collapse(); return; }
			selectedDay = day;
			paint(day);

			const ec = emotionColor(entry.dominantEmotion, t);
			detail.empty();
			detail.style.cssText = `display:block;margin-top:10px;padding:10px 12px;border-radius:8px;background:${t.bgTertiary};border-left:2px solid ${ec};`;

			const i = indexOfDay.get(day) ?? 0;
			const prev = i > 0 ? sorted[i - 1] : undefined;
			const changed = !!prev && prev.dominantEmotion !== entry.dominantEmotion;

			const head = detail.createDiv();
			head.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;';
			head.createSpan().style.cssText = `width:8px;height:8px;border-radius:50%;background:${ec};flex-shrink:0;`;
			head.createSpan({ text: day }).style.cssText = `font-size:11px;color:${t.textMuted};`;

			if (changed && prev) {
				head.createSpan({ text: EMOTION_LABELS[prev.dominantEmotion] }).style.cssText = `font-size:12px;color:${t.textMuted};`;
				head.createSpan({ text: '→' }).style.cssText = `font-size:12px;color:${t.pine};`;
				head.createSpan({ text: EMOTION_LABELS[entry.dominantEmotion] }).style.cssText = `font-size:12px;font-weight:600;color:${ec};`;
			} else {
				head.createSpan({ text: EMOTION_LABELS[entry.dominantEmotion] }).style.cssText = `font-size:12px;font-weight:600;color:${ec};`;
			}

			const days = sustainedOf(day);
			if (days >= 2) {
				head.createSpan({ text: `持续 ${days} 天` })
					.style.cssText = `font-size:10px;color:${t.pine};background:${t.pine}18;border-radius:8px;padding:1px 6px;`;
			}

			const ms = milestoneOfDay.get(day);
			if (ms) {
				head.createSpan({ text: `${ms.icon || '◆'} ${ms.title}` })
					.style.cssText = `font-size:10px;color:${t.pine};background:${t.pine}18;border-radius:8px;padding:1px 6px;`;
			}
			const tp = turningOfDay.get(day);
			if (tp) {
				head.createSpan({ text: `↺ ${tp.title}` })
					.style.cssText = `font-size:10px;color:${t.berry};background:${t.berry}18;border-radius:8px;padding:1px 6px;`;
			}

			if (entry.reason) {
				const reasonRow = detail.createDiv();
				reasonRow.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-bottom:4px;';
				reasonRow.createSpan({ text: '因为' }).style.cssText = `font-size:11px;color:${t.pine};flex-shrink:0;padding-top:2px;`;
				reasonRow.createDiv({ text: entry.reason }).style.cssText = `font-size:13px;line-height:1.6;color:${t.textPrimary};`;
			}

			if (entry.systemNote) {
				const noteRow = detail.createDiv();
				noteRow.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-bottom:4px;';
				noteRow.createSpan({ text: '感受' }).style.cssText = `font-size:11px;color:${t.mist};flex-shrink:0;padding-top:2px;`;
				noteRow.createDiv({ text: entry.systemNote }).style.cssText = `font-size:12px;line-height:1.55;color:${t.textSecondary};`;
			}

			if (entry.triggerEvents.length > 0) {
				const tags = detail.createDiv();
				tags.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;';
				for (const ev of entry.triggerEvents) {
					tags.createSpan({ text: ev })
						.style.cssText = `font-size:10px;color:${t.textSecondary};background:${t.bgPrimary};border-radius:10px;padding:2px 8px;`;
				}
			}

			if (entry.diaryExcerpt) {
				const excerpt = entry.diaryExcerpt
					.replace(/^\s*---\s*$/gm, '')
					.replace(/\n{2,}/g, '\n')
					.trim();
				if (excerpt) {
					detail.createDiv({ text: excerpt })
						.style.cssText = `font-size:11px;color:${t.textMuted};line-height:1.5;margin-top:6px;`;
				}
			}

			const acts = detail.createDiv();
			acts.style.cssText = 'display:flex;gap:6px;margin-top:9px;flex-wrap:wrap;';
			const openBtn = acts.createEl('button', { text: '打开这天日记' });
			openBtn.style.cssText = `background:${t.pine};color:${t.onAccent};border:none;padding:4px 10px;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600;`;
			openBtn.onclick = () => { void this.openDiaryOf(day); };
			const tlBtn = acts.createEl('button', { text: '在时间线里看' });
			tlBtn.style.cssText = `background:transparent;border:1px solid ${t.border};color:${t.textSecondary};padding:4px 10px;border-radius:5px;cursor:pointer;font-size:11px;`;
			tlBtn.onclick = () => { this.triggerEvent('mirror:open-timeline', { date: day }); };
			const closeBtn = acts.createEl('button', { text: '收起' });
			closeBtn.style.cssText = `background:transparent;border:none;color:${t.textMuted};padding:4px 6px;cursor:pointer;font-size:11px;`;
			closeBtn.onclick = () => collapse();

			if (typeof detail.scrollIntoView === 'function') {
				detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			}
		};

		sorted.forEach((entry, i) => {
			const col = cols[i]!;
			col.addEventListener('mouseenter', () => {
				if (selectedDay !== dayOf(entry.date)) col.style.background = `${t.pine}14`;
			});
			col.addEventListener('mouseleave', () => {
				if (selectedDay !== dayOf(entry.date)) col.style.background = 'transparent';
			});
			col.addEventListener('click', () => showDetail(entry));
		});

		// 最近一次状态变化 + 原因
		const lastChange = this.findLastChange(entries);
		if (lastChange) {
			const { prev, cur } = lastChange;
			const line = card.createDiv();
			line.style.cssText = `margin-top:10px;padding:8px 10px;background:${t.bgTertiary};border-left:2px solid ${t.pine};border-radius:0 6px 6px 0;`;
			const head = line.createDiv();
			head.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;margin-bottom:3px;flex-wrap:wrap;';
			head.createSpan({ text: '最近变化' }).style.cssText = `color:${t.textMuted};`;
			head.createSpan({ text: cur.date.slice(0, 10) }).style.cssText = `color:${t.textMuted};`;
			head.createSpan({ text: `${EMOTION_LABELS[prev.dominantEmotion]} → ${EMOTION_LABELS[cur.dominantEmotion]}` })
				.style.cssText = `color:${t.pine};font-weight:600;`;
			if (cur.reason) {
				line.createDiv({ text: cur.reason }).style.cssText = `font-size:12px;line-height:1.55;color:${t.textPrimary};`;
			}
			line.style.cursor = 'help';
			line.setAttribute('title', cur.reason ? `原因：${cur.reason}` : '点开情绪时间线可以看到完整原因');
			line.onclick = () => { this.triggerEvent('mirror:open-timeline'); };
		}
	}

	/** 情绪标签：各情绪占了多少天 */
	private renderEmotionTagsCard(grid: HTMLElement, t: ThemeColors): void {
		const card = this.createCard(grid, '情绪标签', t);
		const entries = this.data.emotionalTimeline.entries;
		if (entries.length === 0) {
			card.createDiv({ text: '还没有足够的日记数据' }).style.cssText = `color:${t.textMuted};font-size:13px;padding:20px;text-align:center;`;
			return;
		}

		const counts = new Map<EmotionCategory, number>();
		for (const e of entries) counts.set(e.dominantEmotion, (counts.get(e.dominantEmotion) || 0) + 1);
		const total = entries.length;
		const list = [...counts.entries()].sort((a, b) => b[1] - a[1]);

		const body = card.createDiv();
		body.style.cssText = 'display:flex;flex-direction:column;gap:9px;overflow-y:auto;min-height:0;';
		for (const [emo, n] of list) {
			const pct = Math.round((n / total) * 100);
			const row = body.createDiv();
			row.style.cssText = 'display:flex;align-items:center;gap:8px;';

			row.createSpan().style.cssText = `width:7px;height:7px;border-radius:50%;background:${emotionColor(emo, t)};flex-shrink:0;`;
			row.createSpan({ text: EMOTION_LABELS[emo] || emo }).style.cssText = `font-size:12px;color:${t.textSecondary};width:44px;flex-shrink:0;`;

			const bar = row.createDiv();
			bar.style.cssText = `flex:1;height:5px;background:${t.bgTertiary};border-radius:3px;overflow:hidden;`;
			bar.createDiv().style.cssText = `height:100%;width:${pct}%;background:${emotionColor(emo, t)};border-radius:3px;`;

			row.createSpan({ text: `${n} 天` }).style.cssText = `font-size:11px;color:${t.textPrimary};width:38px;text-align:right;flex-shrink:0;`;
			row.createSpan({ text: `${pct}%` }).style.cssText = `font-size:10px;color:${t.textMuted};width:30px;text-align:right;flex-shrink:0;`;

			row.setAttribute('title', `${EMOTION_LABELS[emo] || emo}：${n} 天 / 共 ${total} 天`);
		}
	}

	/** 打开某一天的日记原文：按日期在 entries 里找路径，再让 Obsidian 打开 */
	private async openDiaryOf(day: string): Promise<void> {
		const hit = this.data.entries.find(e => (e.date || '').slice(0, 10) === day);
		if (!hit) {
			new Notice(`没有找到 ${day} 的日记原文`);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(hit.path);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf(false).openFile(file);
		} else {
			new Notice(`日记文件不在了：${hit.path}`);
		}
	}

	private renderDisciplineCard(grid: HTMLElement, t: ThemeColors): void {
		const card = this.createCard(grid, '自我规训速览', t);
		const items = this.data.selfDisciplineItems.slice(0, 3);
		if (items.length === 0) {
			card.createDiv({ text: '尚未识别到自我规训' }).style.cssText = `color:${t.textMuted};font-size:13px;padding:20px;text-align:center;`;
			return;
		}
		const list = card.createDiv();
		list.style.cssText = `display:flex;flex-direction:column;gap:12px;`;
		for (const item of items) {
			const row = list.createDiv();
			row.style.cssText = `display:flex;align-items:center;gap:10px;`;
			const dot = row.createSpan();
			dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${disciplineColor(item.status, t)};flex-shrink:0;`;
			if (item.status === 'repeated_unexecuted') dot.style.animation = 'mirror-pulse 2s infinite';
			row.createSpan({ text: item.instruction }).style.cssText = `font-size:13px;flex:1;`;
			row.createSpan({ text: DISCIPLINE_LABELS[item.status] }).style.cssText = `font-size:11px;color:${t.textMuted};`;
		}
	}

	private renderPatternCard(grid: HTMLElement, t: ThemeColors): void {
		const card = this.createCard(grid, '行为模式', t);
		const patterns = this.data.patterns.slice(0, 3);
		if (patterns.length === 0) {
			card.createDiv({ text: '持续书写中，模式正在浮现...' }).style.cssText = `color:${t.textMuted};font-size:13px;padding:20px;text-align:center;`;
			return;
		}
		const list = card.createDiv();
		list.style.cssText = `display:flex;flex-direction:column;gap:14px;`;
		for (const p of patterns) {
			const item = list.createDiv();
			item.style.cssText = `padding:8px 0;`;
			item.createDiv({ text: p.title }).style.cssText = `font-size:14px;font-weight:600;margin-bottom:4px;`;
			item.createDiv({ text: p.description }).style.cssText = `font-size:12px;color:${t.textSecondary};line-height:1.5;margin-bottom:4px;`;
			item.createDiv({ text: p.evidence }).style.cssText = `font-size:11px;color:${t.textMuted};`;
		}
	}

	private createCard(grid: HTMLElement, title: string, t: ThemeColors): HTMLElement {
		const card = grid.createDiv({ cls: 'mirror-card' });
		card.style.cssText = `background:${t.bgCard};border:1px solid ${t.border};border-radius:12px;padding:20px;display:flex;flex-direction:column;overflow:hidden;min-width:0;`;
		card.createDiv({ text: title }).style.cssText = `font-size:14px;font-weight:600;margin-bottom:14px;color:${t.textPrimary};`;
		return card;
	}

	/** 找出最近一次「情绪真正发生变化」的那一对（从旧到新倒着扫） */
	private findLastChange(entries: PluginData['emotionalTimeline']['entries']): { prev: PluginData['emotionalTimeline']['entries'][number]; cur: PluginData['emotionalTimeline']['entries'][number] } | null {
		const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
		for (let i = sorted.length - 1; i > 0; i--) {
			const cur = sorted[i]!;
			const prev = sorted[i - 1]!;
			if (cur.dominantEmotion !== prev.dominantEmotion) return { prev, cur };
		}
		return null;
	}
}
