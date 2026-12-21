// 镜像 · 日记画像系统 — 情绪时间线视图

import { ItemView, WorkspaceLeaf } from 'obsidian';
import type { PluginData, TimelineEntry, Milestone, TurningPoint } from '../types';
import { EMOTION_LABELS } from '../types';
import { getTheme, type ThemeColors } from '../theme';
import { ViewRenderGate } from '../visibility';

export const TIMELINE_VIEW_TYPE = 'mirror-emotional-timeline';

export class EmotionalTimelineView extends ItemView {
	data: PluginData;
	/** 只看状态发生变化的日子（情绪与前一天不同、或里程碑、或转折点） */
	private onlyChanges = false;
	/** 从画像总览点柱子跳过来时，需要落到那一天 */
	private focusDay: string | null = null;
	private gate = new ViewRenderGate(() => this.containerEl, () => this.render());

	constructor(leaf: WorkspaceLeaf, data: PluginData) {
		super(leaf);
		this.data = data;
	}

	getViewType(): string { return TIMELINE_VIEW_TYPE; }
	getDisplayText(): string { return '情绪时间线'; }
	getIcon(): string { return 'clock'; }

	updateData(data: PluginData): void {
		this.data = data;
		this.gate.requestRender();
	}

	/** 定位到某一天：这天的条目会被高亮并滚到可见处 */
	setFocusDay(day: string): void {
		this.focusDay = (day || '').slice(0, 10);
		// 当天的条目在「只看变化」下可能被筛掉，定位就落空了，所以临时关掉筛选
		this.onlyChanges = false;
		this.render();
	}

	async onOpen(): Promise<void> { this.gate.requestRender(); }

	async onClose(): Promise<void> { this.gate.destroy(); }

	private render(): void {
		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		container.empty();
		container.addClass('mirror-scope');
		const t = getTheme();
		container.style.cssText = `padding:20px;overflow-y:auto;height:100%;background:${t.bgPrimary};color:${t.textPrimary};`;

		const timeline = this.data.emotionalTimeline;

		// 先给每天算出「相对前一天有没有变化」，后面渲染和筛选都要用
		const sortedEntries = [...timeline.entries].sort((a, b) => a.date.localeCompare(b.date));
		const prevEmotionByDate = new Map<string, TimelineEntry['dominantEmotion']>();
		for (let i = 0; i < sortedEntries.length; i++) {
			const cur = sortedEntries[i]!;
			const prev = sortedEntries[i - 1];
			prevEmotionByDate.set(cur.date, prev?.dominantEmotion ?? cur.dominantEmotion);
		}

		// 把连续同情绪的日子压成「状态段」，算出每段持续了几天。
		// 一天的波动不算状态变化——129 天里有一百来天情绪标签变过，
		// 全算"变化"就等于没筛。只有持续两天以上的转变才是真的状态切换。
		const segStartLen = new Map<string, number>(); // 段起始日期 -> 该段持续天数
		let runStart = 0;
		for (let i = 1; i <= sortedEntries.length; i++) {
			const ended = i === sortedEntries.length
				|| sortedEntries[i]!.dominantEmotion !== sortedEntries[runStart]!.dominantEmotion;
			if (ended) {
				const len = i - runStart;
				if (runStart > 0 && len >= 2) {
					segStartLen.set(sortedEntries[runStart]!.date, len);
				}
				runStart = i;
			}
		}

		const allItems: Array<{type:'milestone';data:Milestone}|{type:'turning_point';data:TurningPoint}|{type:'entry';data:TimelineEntry}> = [];
		for (const m of timeline.milestones) allItems.push({type:'milestone', data:m});
		for (const tp of timeline.turningPoints) allItems.push({type:'turning_point', data:tp});
		for (const e of timeline.entries) allItems.push({type:'entry', data:e});
		allItems.sort((a,b) => {
			const da = 'date' in a.data ? a.data.date : '';
			const db = 'date' in b.data ? b.data.date : '';
			return db.localeCompare(da);
		});

		if (allItems.length === 0) {
			container.createDiv({text:'还没有日记数据——开始写第一篇日记吧。'})
				.style.cssText = `color:${t.textSecondary};text-align:center;padding:60px 0;`;
			return;
		}

		// ---- 顶部：标题 + 只看变化 ----
		const head = container.createDiv();
		head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;gap:12px;';
		head.createDiv({ text: '情绪时间线' }).style.cssText = 'font-size:16px;font-weight:700;';

		const btn = head.createEl('button', { text: this.onlyChanges ? '只看变化 ●' : '只看变化 ○' });
		btn.style.cssText = `background:${this.onlyChanges ? t.pine : 'transparent'};color:${this.onlyChanges ? t.onAccent : t.textSecondary};border:1px solid ${this.onlyChanges ? t.pine : t.border};padding:5px 12px;border-radius:6px;cursor:pointer;font-size:12px;flex-shrink:0;`;
		btn.onclick = () => {
			this.onlyChanges = !this.onlyChanges;
			this.render();
		};

		// 变化条目在筛选时才有意义，先标记出来
		const isChanged = (e: TimelineEntry): boolean => segStartLen.has(e.date);
		const visible = this.onlyChanges
			? allItems.filter(item => {
				if (item.type !== 'entry') return true; // 里程碑、转折点本身就是变化
				return isChanged(item.data) || item.data.type !== 'normal';
			})
			: allItems;

		if (this.onlyChanges) {
			const shownEntries = visible.filter(v => v.type === 'entry').length;
			const skipped = sortedEntries.length - shownEntries;
			const hint = container.createDiv({
				text: `只剩 ${visible.length} 条｜规则：保留持续两天以上的状态转变、里程碑、转折点；已略过 ${skipped} 天的单日情绪波动（那种波动每天都有，不是真的状态切换）`,
			});
			hint.style.cssText = `font-size:11px;color:${t.textMuted};margin-bottom:10px;line-height:1.55;`;
		}

		const timelineEl = container.createDiv();
		timelineEl.style.cssText = `position:relative;padding-left:30px;`;

		for (const item of visible) {
			if (item.type === 'milestone') this.renderMilestone(timelineEl, item.data, t);
			else if (item.type === 'turning_point') this.renderTurningPoint(timelineEl, item.data, t);
			else this.renderTimelineEntry(timelineEl, item.data, t, prevEmotionByDate.get(item.data.date), segStartLen.get(item.data.date));
		}

		// 从画像总览点某个柱子跳过来：滚到那天，闪一下让人看见
		// 同一天可能同时有「条目」和「里程碑/转折点」两张卡，都标出来，只滚第一个
		if (this.focusDay) {
			const day = this.focusDay;
			const hits = Array.from(timelineEl.querySelectorAll('[data-date]'))
				.filter(el => el.getAttribute('data-date') === day) as HTMLElement[];
			hits.forEach(el => {
				el.style.outline = `1px solid ${t.pine}`;
				el.style.outlineOffset = '2px';
			});
			hits[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
		}
	}

	private renderTimelineEntry(
		parent: HTMLElement,
		entry: TimelineEntry,
		t: ThemeColors,
		prevEmotion?: TimelineEntry['dominantEmotion'],
		sustainedDays?: number,
	): void {
		const changed = !!prevEmotion && prevEmotion !== entry.dominantEmotion;
		const sustained = typeof sustainedDays === 'number';
		const emphasized = changed && sustained;
		const row = parent.createDiv();
		row.setAttribute('data-date', entry.date.slice(0, 10));
		row.style.cssText = `position:relative;padding:12px 16px;margin-bottom:6px;border-left:2px solid ${emphasized ? t.pine : t.border};${emphasized ? `background:${t.bgCard};border-radius:0 8px 8px 0;` : ''}`;
		row.createSpan().style.cssText = `position:absolute;left:-6px;top:16px;width:10px;height:10px;border-radius:50%;background:${emphasized ? t.pine : t.textMuted};`;

		// 日期 + 状态变化
		const head = row.createDiv();
		head.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:5px;flex-wrap:wrap;';
		head.createSpan({ text: entry.date.slice(0, 10) }).style.cssText = `font-size:11px;color:${t.textMuted};`;
		if (changed && prevEmotion) {
			const shift = head.createSpan();
			shift.style.cssText = 'font-size:11px;display:inline-flex;align-items:center;gap:4px;';
			shift.createSpan({ text: EMOTION_LABELS[prevEmotion] }).style.cssText = `color:${t.textMuted};`;
			shift.createSpan({ text: '→' }).style.cssText = `color:${emphasized ? t.pine : t.textMuted};`;
			shift.createSpan({ text: EMOTION_LABELS[entry.dominantEmotion] }).style.cssText = `color:${emphasized ? t.pine : t.textSecondary};font-weight:${emphasized ? 600 : 400};`;
		} else {
			head.createSpan({ text: EMOTION_LABELS[entry.dominantEmotion] }).style.cssText = `font-size:11px;color:${t.textSecondary};`;
		}
		// 这段状态持续了几天——一眼区分"真变化"和"一天的情绪波动"
		if (sustained) {
			head.createSpan({ text: `持续 ${sustainedDays} 天` })
				.style.cssText = `font-size:10px;color:${t.pine};background:${t.pine}18;border-radius:8px;padding:1px 6px;`;
		}

		// 原因：放在最显眼的位置，这是用户最想看的
		if (entry.reason) {
			const reasonRow = row.createDiv();
			reasonRow.style.cssText = `display:flex;gap:6px;align-items:flex-start;margin-bottom:4px;`;
			reasonRow.createSpan({ text: '因为' }).style.cssText = `font-size:11px;color:${t.pine};flex-shrink:0;padding-top:2px;`;
			reasonRow.createDiv({ text: entry.reason }).style.cssText = `font-size:13px;line-height:1.6;color:${t.textPrimary};`;
		}

		// 感受解读放次一级
		if (entry.systemNote) {
			const noteRow = row.createDiv();
			noteRow.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-bottom:4px;';
			noteRow.createSpan({ text: '感受' }).style.cssText = `font-size:11px;color:${t.mist};flex-shrink:0;padding-top:2px;`;
			noteRow.createDiv({ text: entry.systemNote }).style.cssText = `font-size:12px;line-height:1.55;color:${t.textSecondary};`;
		}

		// 触发事件做成小标签，便于扫读
		if (entry.triggerEvents.length > 0) {
			const tags = row.createDiv();
			tags.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;';
			for (const ev of entry.triggerEvents) {
				const tag = tags.createSpan({ text: ev });
				tag.style.cssText = `font-size:10px;color:${t.textSecondary};background:${t.bgTertiary};border-radius:10px;padding:2px 8px;`;
			}
		}

		// 原文摘录，最弱
		if (entry.diaryExcerpt) {
			row.createDiv({ text: entry.diaryExcerpt }).style.cssText = `font-size:11px;color:${t.textMuted};line-height:1.5;margin-top:6px;`;
		}
	}

	private renderTurningPoint(parent: HTMLElement, tp: TurningPoint, t: ThemeColors): void {
		const row = parent.createDiv();
		row.setAttribute('data-date', tp.date.slice(0, 10));
		row.style.cssText = `position:relative;padding:14px 16px;margin-bottom:8px;border-left:3px solid ${t.berry};background:${t.bgCard};border-radius:8px;`;
		row.createSpan().style.cssText = `position:absolute;left:-9px;top:18px;width:16px;height:16px;border-radius:50%;background:${t.berry};box-shadow:0 0 12px ${t.berry}66;`;
		const h = row.createDiv();
		h.style.cssText = `display:flex;align-items:center;gap:6px;margin-bottom:6px;`;
		h.createSpan({text:'↺'}).style.cssText = `font-size:16px;color:${t.berry};`;
		h.createSpan({text:tp.title}).style.cssText = `font-size:14px;font-weight:600;color:${t.berry};`;
		row.createDiv({text:tp.date}).style.cssText = `font-size:11px;color:${t.textMuted};margin-bottom:4px;`;

		// 从 A 到 B：把两段分别标色，一眼看出往哪个方向变了
		const shift = row.createDiv();
		shift.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-bottom:4px;';
		shift.createSpan({ text: '状态' }).style.cssText = `font-size:11px;color:${t.textMuted};flex-shrink:0;padding-top:2px;`;
		const shiftBody = shift.createDiv();
		shiftBody.style.cssText = 'font-size:12px;line-height:1.55;';
		shiftBody.createSpan({ text: tp.before }).style.cssText = `color:${t.textMuted};`;
		shiftBody.createSpan({ text: ' → ' }).style.cssText = `color:${t.berry};`;
		shiftBody.createSpan({ text: tp.after }).style.cssText = `color:${t.textPrimary};`;

		// 原因：这是转折点最有价值的部分，之前一直没显示
		if (tp.evidence) {
			const reason = row.createDiv();
			reason.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-top:2px;';
			reason.createSpan({ text: '原因' }).style.cssText = `font-size:11px;color:${t.berry};flex-shrink:0;padding-top:2px;`;
			reason.createDiv({ text: tp.evidence }).style.cssText = `font-size:12px;line-height:1.55;color:${t.textSecondary};`;
		}
	}

	private renderMilestone(parent: HTMLElement, ms: Milestone, t: ThemeColors): void {
		const row = parent.createDiv();
		row.setAttribute('data-date', ms.date.slice(0, 10));
		row.style.cssText = `position:relative;padding:14px 16px;margin-bottom:8px;border-left:3px solid ${t.pine};background:${t.bgCard};border-radius:8px;`;
		row.createSpan().style.cssText = `position:absolute;left:-9px;top:18px;width:16px;height:16px;border-radius:50%;background:${t.pine};box-shadow:0 0 12px ${t.pine}66;`;
		const h = row.createDiv();
		h.style.cssText = `display:flex;align-items:center;gap:6px;margin-bottom:6px;`;
		h.createSpan({text:ms.icon||'🏔'}).style.cssText = `font-size:16px;`;
		h.createSpan({text:ms.title}).style.cssText = `font-size:14px;font-weight:600;color:${t.pine};`;
		row.createDiv({text:ms.date}).style.cssText = `font-size:11px;color:${t.textMuted};margin-bottom:4px;`;
		row.createDiv({text:ms.description}).style.cssText = `font-size:12px;color:${t.textSecondary};line-height:1.5;`;
	}
}
