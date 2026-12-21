// 镜像 · 日记画像系统 — 关系网络视图

import { ItemView, WorkspaceLeaf } from 'obsidian';
import type { PluginData } from '../types';
import { EMOTION_LABELS } from '../types';
import { getTheme, relationColor, type ThemeColors } from '../theme';
import { ViewRenderGate } from '../visibility';
import { getUnresolvedIdentityCases } from '../identity';
import {
	buildPersonGraphNodes,
	findPersonGraphNode,
	findPersonGraphNodesByName,
	type PersonGraphNode,
} from '../identity-graph';
import { renderIdentityPendingPanel } from '../identity-panel';
import type { IdentityDecision } from '../types';

export const RELATION_VIEW_TYPE = 'mirror-relation-graph';

export class RelationshipGraphView extends ItemView {
	data: PluginData;
	private panelEl: HTMLElement | null = null;
	private canvasEl: HTMLElement | null = null;
	private nodesContainer: HTMLElement | null = null;
	/** 当前详情跟随稳定 person ID，而不是显示名 */
	private selectedPersonId: string | null = null;
	private pendingOpen = false;
	private pendingHostEl: HTMLElement | null = null;
	private pendingEntryBtn: HTMLButtonElement | null = null;
	private pendingScrollTop = 0;
	private scale = 1;
	/** 自动适配得到的重置缩放（桌面固定为 1） */
	private autoScale = 1;
	private panX = 0;
	private panY = 0;
	private initialDistance = 0;
	private resizeObserver: ResizeObserver | null = null;
	private lastW = 0;
	private lastH = 0;
	private gate = new ViewRenderGate(() => this.containerEl, () => this.render());

	constructor(leaf: WorkspaceLeaf, data: PluginData) {
		super(leaf);
		this.data = data;
	}

	getViewType(): string { return RELATION_VIEW_TYPE; }
	getDisplayText(): string { return '关系网络'; }
	getIcon(): string { return 'git-branch'; }

	updateData(data: PluginData): void {
		this.data = data;
		this.gate.requestRender();
	}

	selectPerson(name: string): void {
		const node = findPersonGraphNodesByName(this.data, name)[0];
		if (node) this.showPersonDetail(node);
	}

	selectPersonById(personId: string): void {
		const node = findPersonGraphNode(this.data, personId);
		if (node) this.showPersonDetail(node);
	}

	async onOpen(): Promise<void> { this.gate.requestRender(); }

	private isMobile(): boolean {
		return activeDocument.body.clientWidth < 600;
	}

	/** 面板、工具栏、按钮、表单控件上的鼠标/触摸/滚轮事件不应触发画布平移或缩放 */
	private isUiEvent(target: EventTarget | null): boolean {
		const el = target as Element | null;
		if (!el || typeof el.closest !== 'function') return false;
		return !!el.closest(
			'.mirror-pending-host, .mirror-pending-panel, .mirror-pending-entry, .mirror-graph-panel, .mirror-mobile-overlay, .mirror-graph-toolbar, button, select, input, textarea, a',
		);
	}

	private applyTransform(): void {
		if (this.nodesContainer) {
			this.nodesContainer.style.transform = `scale(${this.scale}) translate(${this.panX}px, ${this.panY}px)`;
		}
	}

	private zoomIn(): void {
		this.scale = Math.min(3, this.scale + 0.15);
		this.applyTransform();
	}

	private zoomOut(): void {
		this.scale = Math.max(0.2, this.scale - 0.15);
		this.applyTransform();
	}

	private zoomReset(): void {
		// 布局本身已经按容器尺寸适配好了，不再靠缩小来"把东西塞进去"
		// （原来用 500/(人数*60) 缩小，32 人时缩到 0.26，字全糊了）
		// 手机端除非极窄/极矮容器仍装不下，否则 autoScale 也是 1。
		this.scale = this.autoScale;
		this.panX = 0;
		this.panY = 0;
		this.applyTransform();
	}

	private setupDragPan(): void {
		if (!this.canvasEl) return;
		let dragging = false;
		let sx = 0, sy = 0;

		this.canvasEl.style.cursor = 'grab';

		this.canvasEl.addEventListener('mousedown', (e: MouseEvent) => {
			if (e.button !== 0 || this.isUiEvent(e.target)) return;
			dragging = true;
			sx = e.clientX - this.panX;
			sy = e.clientY - this.panY;
			this.canvasEl!.style.cursor = 'grabbing';
			e.preventDefault();
		});

		this.canvasEl.addEventListener('mousemove', (e: MouseEvent) => {
			if (dragging) {
				this.panX = e.clientX - sx;
				this.panY = e.clientY - sy;
				this.applyTransform();
			}
		});

		const stop = () => {
			dragging = false;
			if (this.canvasEl) this.canvasEl.style.cursor = 'grab';
		};
		this.canvasEl.addEventListener('mouseup', stop);
		this.canvasEl.addEventListener('mouseleave', stop);
	}

	private render(): void {
		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		const previousPanel = container.querySelector('.mirror-pending-panel');
		if (previousPanel && this.pendingOpen) this.pendingScrollTop = previousPanel.scrollTop;
		container.empty();
		this.pendingEntryBtn = null;
		container.addClass('mirror-scope');
		const t = getTheme();
		container.style.cssText = `display:flex;height:100%;background:${t.bgPrimary};position:relative;`;

		this.canvasEl = container.createDiv({ cls: 'mirror-graph-canvas' });
		this.canvasEl.style.cssText = `flex:1;overflow:hidden;position:relative;`;

		// 缩放工具栏
		const toolbar = this.canvasEl.createDiv({ cls: 'mirror-graph-toolbar' });
		toolbar.style.cssText = `position:absolute;bottom:16px;right:16px;display:flex;gap:4px;z-index:150;`;
		const btnStyle = `width:32px;height:32px;border-radius:8px;border:1px solid ${t.border};background:${t.bgCard};color:${t.textPrimary};font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;`;

		const zb = toolbar.createEl('button', { text: '+' });
		zb.style.cssText = btnStyle;
		zb.onclick = () => this.zoomIn();

		const zob = toolbar.createEl('button', { text: '−' });
		zob.style.cssText = btnStyle;
		zob.onclick = () => this.zoomOut();

		const rb = toolbar.createEl('button', { text: '⟲' });
		rb.style.cssText = `${btnStyle}font-size:14px;`;
		rb.setAttribute('title', '重置缩放');
		rb.onclick = () => this.zoomReset();

		// 内层节点容器：独立层叠上下文，节点 z-index 只在画布层内生效，不会盖住待确认面板/工具栏
		this.nodesContainer = this.canvasEl.createDiv({ cls: 'mirror-graph-nodes' });
		this.nodesContainer.style.cssText = `position:absolute;inset:0;z-index:0;isolation:isolate;transform-origin:center center;transition:transform 0.2s ease;`;

		// 滚轮缩放（面板/控件内滚动不拦截）
		this.canvasEl.addEventListener('wheel', (e: WheelEvent) => {
			if (this.isUiEvent(e.target)) return;
			e.preventDefault();
			if (e.deltaY < 0) this.zoomIn();
			else this.zoomOut();
		}, { passive: false });

		// 拖拽平移
		this.setupDragPan();

		// 轻量待确认入口：只在有未决人物线索时出现
		this.pendingHostEl = this.canvasEl.createDiv({ cls: 'mirror-pending-host' });
		this.renderPendingEntry();

		if (this.isMobile()) {
			this.panelEl = null;
			this.setupMobileZoom();
		} else {
			this.panelEl = container.createDiv({ cls: 'mirror-graph-panel' });
			this.panelEl.style.cssText = `width:0;overflow:hidden;background:${t.bgCard};border-left:1px solid ${t.border};transition:width 0.25s ease;`;
		}

		this.renderNodes(t);
		this.zoomReset();
		if (this.selectedPersonId) {
			const target = findPersonGraphNode(this.data, this.selectedPersonId);
			if (target) this.showPersonDetail(target);
			else this.selectedPersonId = null;
		}

		// 容器尺寸变了（开详情面板、拉窗口）要重新排，否则节点会挤出可见区域
		this.resizeObserver?.disconnect();
		if (typeof ResizeObserver !== 'undefined') {
			this.resizeObserver = new ResizeObserver(() => {
				if (!this.canvasEl) return;
				const w = this.canvasEl.clientWidth;
				const h = this.canvasEl.clientHeight;
				if (Math.abs(w - this.lastW) < 24 && Math.abs(h - this.lastH) < 24) return;
				this.lastW = w;
				this.lastH = h;
				this.renderNodes(getTheme());
				if (this.isMobile()) this.zoomReset();
			});
			this.resizeObserver.observe(this.canvasEl);
		}
	}

	async onClose(): Promise<void> {
		this.gate.destroy();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
	}

	private setupMobileZoom(): void {
		if (!this.canvasEl) return;
		this.canvasEl.addEventListener('touchstart', (e: TouchEvent) => {
			if (this.isUiEvent(e.target)) return;
			if (e.touches.length === 2) {
				this.initialDistance = Math.hypot(
					e.touches[0]!.clientX - e.touches[1]!.clientX,
					e.touches[0]!.clientY - e.touches[1]!.clientY,
				);
			}
		}, { passive: true });
		this.canvasEl.addEventListener('touchmove', (e: TouchEvent) => {
			if (this.isUiEvent(e.target)) return;
			if (e.touches.length === 2) {
				const d = Math.hypot(
					e.touches[0]!.clientX - e.touches[1]!.clientX,
					e.touches[0]!.clientY - e.touches[1]!.clientY,
				);
				if (this.initialDistance > 0 && d > 0) {
					this.scale = Math.max(0.2, Math.min(3, this.scale * (d / this.initialDistance)));
					this.applyTransform();
				}
			}
		}, { passive: true });
		this.canvasEl.addEventListener('touchend', () => { this.initialDistance = 0; }, { passive: true });
	}

	private triggerIdentityDecision(decision: IdentityDecision): void {
		const wsAny = this.app.workspace as unknown as { trigger: (name: string, ...args: unknown[]) => void };
		wsAny.trigger('mirror:identity-decide', decision);
	}

	private capturePendingScroll(): void {
		const panel = this.pendingHostEl?.querySelector('.mirror-pending-panel');
		if (panel) this.pendingScrollTop = panel.scrollTop;
	}

	private renderPendingEntry(): void {
		if (!this.canvasEl) return;
		const cases = getUnresolvedIdentityCases(this.data);
		this.pendingEntryBtn = null;
		if (cases.length === 0) {
			this.pendingOpen = false;
			this.pendingScrollTop = 0;
			if (this.pendingHostEl) {
				this.pendingHostEl.empty();
				this.pendingHostEl.classList.remove('is-open');
			}
			return;
		}
		const btn = this.canvasEl.createEl('button', {
			cls: 'mirror-pending-entry',
			text: `人物待确认 · ${cases.length}`,
		});
		btn.setAttribute('type', 'button');
		btn.setAttribute('aria-expanded', this.pendingOpen ? 'true' : 'false');
		btn.onclick = (e) => {
			e.stopPropagation();
			this.pendingOpen = !this.pendingOpen;
			if (!this.pendingOpen) this.pendingScrollTop = 0;
			this.syncPendingPanel();
		};
		this.pendingEntryBtn = btn;
		this.syncPendingPanel();
	}

	private syncPendingPanel(): void {
		const host = this.pendingHostEl;
		if (!host) return;
		host.empty();
		const cases = getUnresolvedIdentityCases(this.data);
		const open = this.pendingOpen && cases.length > 0;
		if (!open) {
			this.pendingOpen = false;
			host.classList.remove('is-open');
			this.pendingEntryBtn?.setAttribute('aria-expanded', 'false');
			return;
		}
		// 打开时 host 接管画布点击，防止面板/空白处点穿到图层节点；关闭后恢复图交互
		host.classList.add('is-open');
		this.pendingEntryBtn?.setAttribute('aria-expanded', 'true');
		// host 只负责定位，renderer 自己管理子节点；不覆写 host 的 class
		const panel = host.createDiv({ cls: 'mirror-pending-panel' });
		renderIdentityPendingPanel(panel, this.data, {
			onDecide: (decision) => {
				this.capturePendingScroll();
				this.triggerIdentityDecision(decision);
			},
			onClose: () => {
				this.pendingOpen = false;
				this.pendingScrollTop = 0;
				this.syncPendingPanel();
			},
		});
		if (this.pendingScrollTop > 0) panel.scrollTop = this.pendingScrollTop;
		panel.addEventListener('scroll', () => { this.pendingScrollTop = panel.scrollTop; }, { passive: true });
	}

	private renderNodes(t: ThemeColors): void {
		if (!this.nodesContainer) return;
		this.nodesContainer.empty();

		// 节点以稳定 person ID 为单位：同名不同 ID 各自成节点，别名归一，事件不串
		const people = buildPersonGraphNodes(this.data);
		if (people.length === 0) {
			this.nodesContainer.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;`;
			this.nodesContainer.createDiv({ text: '还没有足够的人际关系数据——继续写日记吧。' })
				.style.cssText = `color:${t.textSecondary};font-size:14px;text-align:center;`;
			return;
		}
		this.nodesContainer.style.cssText = `position:absolute;inset:0;z-index:0;isolation:isolate;transform-origin:center center;transition:transform 0.2s ease;`;

		// ---- 亲近度排序 ----
		// 用字典序，不用加权（加权系数只能拍脑袋，解释不清为什么妈妈排在老同学后面）：
		//   1) 提及次数多 = 在你生活里出现得多，这是最硬的事实
		//   2) 同次数再比 AI 给的情感距离（越近越靠前）
		//   3) 仍并列就按名字，保证每次渲染顺序稳定
		const distOf = (node: PersonGraphNode): number => {
			const d = Number(node.emotionalDistance);
			return Math.max(0, Math.min(1, Number.isFinite(d) ? d : 0.5));
		};
		const maxMentions = Math.max(...people.map((node) => node.totalMentions), 1);
		const ranked = [...people].sort((a, b) => {
			if (b.totalMentions !== a.totalMentions) return b.totalMentions - a.totalMentions;
			const da = distOf(a);
			const db = distOf(b);
			if (da !== db) return da - db;
			return a.label.localeCompare(b.label, 'zh') || a.personId.localeCompare(b.personId);
		});

		// ---- 画布尺寸 ----
		// 节点改用像素定位。原来用百分比：r = distance*150+25，最大 145%，
		// 从中心 50% 算出去能到 195%，而画布 overflow:hidden —— 32 个节点里
		// 31 个直接被裁到容器外，剩下那个就是用户看到的"位置不对"。
		const w = this.nodesContainer.clientWidth || this.canvasEl?.clientWidth || 800;
		const h = this.nodesContainer.clientHeight || this.canvasEl?.clientHeight || 600;
		this.lastW = this.canvasEl?.clientWidth || w;
		this.lastH = this.canvasEl?.clientHeight || h;
		const cx = w / 2;
		const cy = h / 2;
		// 手机端按画布可用宽度收紧人物圆圈、中心节点和环半径；桌面尺寸保持原样。
		const mobile = this.isMobile();
		const minMobileSize = Math.max(26, Math.min(34, w * 0.075));
		const maxMobileSize = Math.min(42, minMobileSize + 12);
		const selfSize = mobile ? Math.round(Math.max(34, Math.min(40, w * 0.1))) : 50;
		// 留出节点半径和一点边距，保证最外圈也完整可见；手机端先按可用宽度排环，
		// 高度不够时交给下面的 autoScale 整体等比适配，避免压扁环距导致圆点相撞。
		const half = mobile
			? Math.max(70, w / 2 - (maxMobileSize / 2 + 6))
			: Math.max(70, Math.min(w, h) / 2 - 40);

		const sizeOf = (node: PersonGraphNode): number => {
			if (!mobile) return Math.max(40, Math.min(72, 16 + (node.totalMentions / maxMentions) * 40));
			const ratio = Math.max(0, Math.min(1, node.totalMentions / Math.max(1, maxMentions)));
			return Math.round(minMobileSize + ratio * (maxMobileSize - minMobileSize));
		};

		// ---- 分环装填 ----
		// 内圈 = 最亲近，往外依次疏远。每环按周长算能放几个，
		// 装不下的自动往下一环走，最后一环兜底全收。
		// 手机端 3 环可容纳约 38 人，环间距约 44px；更多人时才启用 4 环兜底
		const mobileThreeRings = ranked.length <= 38;
		const ringScales = mobile
			? (mobileThreeRings ? [0.39, 0.685, 0.98] : [0.38, 0.58, 0.78, 0.98])
			: [0.36, 0.62, 0.82, 0.97];
		const GAP = 14;
		// 圆心间距同时保证视觉不挤压、44px 触摸命中区域不互相抢点
		const spacing = mobile ? (mobileThreeRings ? 52 : 48) : 52 + GAP;
		// 手机端内环半径至少给中心节点和最大人物圆留出 8px 间隙
		const innerFloor = mobile ? selfSize / 2 + maxMobileSize / 2 + 8 : 0;
		const placed: Array<{ node: PersonGraphNode; x: number; y: number; size: number; ring: number }> = [];
		let idx = 0;
		let ring = 0;
		while (idx < ranked.length && ring < ringScales.length) {
			const isLast = ring === ringScales.length - 1;
			const rawR = half * ringScales[ring]!;
			const R = mobile && ring === 0 ? Math.min(half, Math.max(rawR, innerFloor)) : rawR;
			const cap = Math.max(1, Math.floor((2 * Math.PI * R) / spacing));
			const take = isLast ? ranked.length - idx : Math.min(cap, ranked.length - idx);
			if (take > 0) {
				// 手机端相邻环错开半个步长，避免上下两环在同角度贴在一起
				const ringOffset = mobile && ring % 2 === 1 ? Math.PI / take : 0;
				for (let j = 0; j < take; j++) {
					const node = ranked[idx + j]!;
					// 从 12 点开始顺时针，环内顺序就是亲近顺序
					const angle = -Math.PI / 2 + ringOffset + (j / take) * Math.PI * 2;
					placed.push({
						node, ring,
						x: cx + R * Math.cos(angle),
						y: cy + R * Math.sin(angle),
						size: sizeOf(node),
					});
				}
				idx += take;
			}
			if (idx >= ranked.length) break;
			ring++;
		}

		// 自动适配：常规手机布局已按可用宽度排好（重置缩放为 1）；
		// 只有极窄/极矮容器仍装不下时才收一点，避免节点被裁掉。
		if (mobile) {
			let extentX = selfSize / 2;
			let extentY = selfSize / 2;
			for (const pos of placed) {
				extentX = Math.max(extentX, Math.abs(pos.x - cx) + pos.size / 2);
				extentY = Math.max(extentY, Math.abs(pos.y - cy) + pos.size / 2);
			}
			const fit = Math.min(
				1,
				(w / 2 - 2) / Math.max(1, extentX),
				(h / 2 - 2) / Math.max(1, extentY),
			);
			this.autoScale = Math.max(0.2, Math.round(fit * 1000) / 1000);
		} else {
			this.autoScale = 1;
		}

		// ---- 连线（从中心"我"连到每个节点）----
		for (const pos of placed) {
			const dx = pos.x - cx;
			const dy = pos.y - cy;
			const len = Math.sqrt(dx * dx + dy * dy);
			if (len < 1) continue;
			const angle = Math.atan2(dy, dx) * (180 / Math.PI);
			const color = relationColor(pos.node.emotionalTone, t);
			// 越亲近线越粗，外圈细到接近虚线的观感
			const dist = Math.max(0, Math.min(1, Number(pos.node.emotionalDistance) || 0.5));
			const lineW = Math.max(1, 3 - dist * 2);

			const line = this.nodesContainer.createDiv();
			line.style.cssText = `position:absolute;left:${cx}px;top:${cy}px;width:${len}px;height:${lineW}px;background:${color};opacity:0.3;transform-origin:0 50%;transform:rotate(${angle}deg);pointer-events:none;z-index:0;border-radius:1px;`;
			if (lineW < 2) {
				line.style.background = `repeating-linear-gradient(90deg, ${color}44 0px, ${color}44 4px, transparent 4px, transparent 8px)`;
			}
		}

		// ---- 节点 ----
		for (let k = 0; k < placed.length; k++) {
			const pos = placed[k]!;
			const graphNode = pos.node;
			const color = relationColor(graphNode.emotionalTone, t);

			const nodeEl = this.nodesContainer.createDiv({ cls: 'mirror-graph-node' });
			// 越亲近层级越高，避免内圈被外圈盖住；上限 300 低于中心节点
			const z = Math.max(10, 300 - k);
			nodeEl.setAttribute('data-person-id', graphNode.personId);
			nodeEl.setAttribute('data-person-label', graphNode.label);
			nodeEl.setAttribute('aria-label', graphNode.label);
			const fontSize = mobile
				? Math.max(11, Math.min(13, pos.size / 3.2))
				: Math.max(11, pos.size / 4);
			// 手机端小圆里多行排版更紧凑，3 字名/同名序号换行后仍完整可读
			const compactText = mobile ? 'line-height:1.08;letter-spacing:-0.01em;text-align:center;word-break:break-all;' : '';
			nodeEl.style.cssText = `position:absolute;left:${pos.x}px;top:${pos.y}px;width:${pos.size}px;height:${pos.size}px;border-radius:50%;background:${color};display:flex;align-items:center;justify-content:center;color:${t.onAccent};font-size:${fontSize}px;font-weight:600;cursor:pointer;transform:translate(-50%,-50%);box-shadow:0 2px 12px ${color}44;z-index:${z};${compactText}`;
			nodeEl.textContent = graphNode.nodeText;
			const aliasLine = graphNode.aliases.length > 0 ? `\n确认别名：${graphNode.aliases.join('、')}` : '';
			nodeEl.setAttribute(
				'title',
				`${graphNode.label}${graphNode.sameNameDuplicate ? `（同名第 ${graphNode.duplicateIndex}/${graphNode.duplicateCount} 位，档案 ${graphNode.personId}）` : ''}${aliasLine}\n提及 ${graphNode.totalMentions} 次 · ${EMOTION_LABELS[graphNode.emotionalTone]}\n第 ${pos.ring + 1} 圈（越靠内越亲近）`,
			);
			nodeEl.onclick = (e) => { e.stopPropagation(); this.showPersonDetail(graphNode); };
			nodeEl.onmouseenter = () => { nodeEl.style.transition = 'transform 0.2s'; nodeEl.style.transform = 'translate(-50%,-50%) scale(1.15)'; };
			nodeEl.onmouseleave = () => { nodeEl.style.transform = 'translate(-50%,-50%) scale(1)'; };
		}

		// 中心节点 "我"
		const selfNode = this.nodesContainer.createDiv({ cls: 'mirror-graph-self', text: '我' });
		selfNode.style.cssText = `position:absolute;left:${cx}px;top:${cy}px;width:${selfSize}px;height:${selfSize}px;border-radius:50%;background:${t.pine};display:flex;align-items:center;justify-content:center;color:${t.onAccent};font-size:13px;font-weight:700;transform:translate(-50%,-50%);box-shadow:0 0 20px ${t.pine}44;z-index:200;`;

		// 重排尺寸后保持当前缩放/平移，同时确保节点层始终有独立层叠上下文
		this.applyTransform();
	}

	private showPersonDetail(node: PersonGraphNode): void {
		this.selectedPersonId = node.personId;
		if (this.isMobile()) {
			this.showMobileDetail(node);
		} else {
			this.showDesktopDetail(node);
		}
	}

	private showDesktopDetail(node: PersonGraphNode): void {
		const t = getTheme();
		if (!this.panelEl || !this.canvasEl) return;
		// 侧栏固定宽度，画布继续占据剩余空间；否则画布会被压成 0 宽导致图消失、其他节点点不到
		this.panelEl.style.flex = '0 0 320px';
		this.panelEl.style.boxSizing = 'border-box';
		this.panelEl.style.width = '320px';
		this.panelEl.style.padding = '20px';
		this.panelEl.style.overflowY = 'auto';
		this.canvasEl.style.flex = '1 1 auto';
		this.canvasEl.style.minWidth = '0';
		this.panelEl.empty();
		this.renderDetailContent(this.panelEl, node, t, () => this.hideDesktopPanel());
	}

	private hideDesktopPanel(): void {
		if (!this.panelEl || !this.canvasEl) return;
		this.selectedPersonId = null;
		this.panelEl.removeAttribute('data-detail-person-id');
		this.panelEl.style.flex = '0 1 auto';
		this.panelEl.style.width = '0';
		this.panelEl.style.padding = '0';
		this.panelEl.style.overflow = 'hidden';
		this.panelEl.empty();
		this.canvasEl.style.flex = '1';
		this.canvasEl.style.minWidth = '';
	}

	private showMobileDetail(node: PersonGraphNode): void {
		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		const t = getTheme();
		// 同一时刻只保留一个移动端详情遮罩，避免重绘/重复点击叠层
		container.querySelectorAll('.mirror-mobile-overlay').forEach((el) => el.remove());

		const overlay = container.createDiv({ cls: 'mirror-mobile-overlay' });
		overlay.style.cssText = `position:absolute;inset:0;background:var(--mirror-overlay);z-index:200;display:flex;align-items:flex-start;justify-content:center;`;
		overlay.onclick = (e) => {
			if (e.target === overlay) { overlay.remove(); this.selectedPersonId = null; }
		};

		const panel = overlay.createDiv();
		panel.style.cssText = `width:90%;max-height:85%;margin-top:10%;background:${t.bgCard};border-radius:16px;overflow-y:auto;padding:20px;box-shadow:0 8px 40px var(--mirror-shadow);`;
		panel.onclick = (e) => { e.stopPropagation(); };

		this.renderDetailContent(panel, node, t, () => { overlay.remove(); this.selectedPersonId = null; });
	}

	private renderDetailContent(panel: HTMLElement, node: PersonGraphNode, t: ThemeColors, onClose: () => void): void {
		panel.setAttribute('data-detail-person-id', node.personId);
		const closeBtn = panel.createEl('button', { text: '✕', cls: 'mirror-person-detail-close' });
		closeBtn.style.cssText = `position:absolute;top:12px;right:16px;background:transparent;border:none;color:${t.textMuted};font-size:18px;cursor:pointer;z-index:1;`;
		closeBtn.onclick = onClose;

		const header = panel.createDiv();
		header.style.cssText = `display:flex;align-items:center;gap:12px;margin-bottom:20px;margin-top:8px;padding-right:32px;`;
		const avatar = header.createDiv({ text: node.name[0] });
		avatar.style.cssText = `width:48px;height:48px;border-radius:50%;background:${relationColor(node.emotionalTone, t)};color:${t.onAccent};display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:600;flex-shrink:0;`;
		const info = header.createDiv();
		info.style.cssText = `min-width:0;`;
		info.createDiv({ text: node.label, cls: 'mirror-person-detail-name' }).style.cssText = `font-size:16px;font-weight:600;color:${t.textPrimary};overflow:hidden;text-overflow:ellipsis;`;
		info.createDiv({ text: `提及 ${node.totalMentions} 次 · ${node.lastMention || '—'}` }).style.cssText = `font-size:12px;color:${t.textMuted};margin-top:4px;`;

		const toneTag = panel.createDiv({ text: `情感基调: ${EMOTION_LABELS[node.emotionalTone]}` });
		toneTag.style.cssText = `display:inline-block;font-size:12px;color:${relationColor(node.emotionalTone,t)};background:${relationColor(node.emotionalTone,t)}22;padding:4px 10px;border-radius:12px;margin-bottom:16px;`;

		// 人物档案严格跟随当前节点 ID；不再按显示名把同名人物的事件合在一起
		const box = panel.createDiv({ cls: 'mirror-identity-history' });
		box.style.cssText = `margin-bottom:16px;padding:12px;background:${t.bgTertiary};border-radius:8px;`;
		box.createDiv({ text: '人物档案' }).style.cssText = `font-size:12px;font-weight:600;color:${t.textPrimary};margin-bottom:6px;`;
		if (node.sameNameDuplicate) {
			box.createDiv({ text: `同名区分：${node.label}（第 ${node.duplicateIndex}/${node.duplicateCount} 位，事件与其他同名人物互不合并）` })
				.style.cssText = `font-size:12px;color:${t.apricot};margin-bottom:6px;word-break:break-word;`;
		}
		if (node.aliases.length > 0) {
			box.createDiv({ text: `确认别名：${node.aliases.join('、')}` })
				.style.cssText = `font-size:12px;color:${t.textSecondary};margin-bottom:6px;word-break:break-word;`;
		}
		box.createDiv({ text: `档案 ID：${node.personId}` })
			.style.cssText = `font-size:11px;color:${t.textMuted};word-break:break-all;`;

		panel.createDiv({ text: '提及时间线' }).style.cssText = `font-size:13px;font-weight:600;margin-bottom:10px;color:${t.textPrimary};`;

		const mentions = [...node.mentions].reverse().slice(0, 15);
		if (mentions.length === 0) {
			panel.createDiv({ text: '暂无提及记录' }).style.cssText = `color:${t.textMuted};font-size:12px;padding:8px 0;`;
		}
		// 按天索引当天原因，让每个提及都带上"那天发生了什么"
		const reasonByDay = new Map<string, string>();
		for (const e of this.data.emotionalTimeline.entries) {
			if (e.reason) reasonByDay.set((e.date || '').slice(0, 10), e.reason);
		}
		for (const m of mentions) {
			const row = panel.createDiv({ cls: 'mirror-person-detail-mention' });
			row.setAttribute('data-mention-source', m.source);
			row.style.cssText = `padding:8px 0;border-bottom:1px solid ${t.border};`;
			row.createDiv({ text: m.date }).style.cssText = `font-size:11px;color:${t.textMuted};margin-bottom:3px;`;
			row.createDiv({ text: m.context }).style.cssText = `font-size:12px;color:${t.textSecondary};line-height:1.5;word-break:break-word;`;
			if (m.summary && m.summary !== m.context) {
				row.createDiv({ text: `互动：${m.summary}` }).style.cssText = `font-size:11px;color:${t.textMuted};line-height:1.5;margin-top:2px;word-break:break-word;`;
			}
			const dayReason = reasonByDay.get((m.date || '').slice(0, 10));
			if (dayReason && dayReason !== m.context) {
				const r = row.createDiv();
				r.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin-top:4px;';
				r.createSpan({ text: '当天' }).style.cssText = `font-size:10px;color:${t.pine};flex-shrink:0;padding-top:2px;`;
				r.createDiv({ text: dayReason }).style.cssText = `font-size:11px;color:${t.textMuted};line-height:1.5;word-break:break-word;`;
			}
		}

		if (node.totalMentions >= 3) {
			const insight = panel.createDiv();
			insight.style.cssText = `margin-top:16px;padding:12px;background:${t.bgTertiary};border-radius:8px;border-left:3px solid ${t.mist};word-break:break-word;`;
			insight.createDiv({ text: '画像洞察' }).style.cssText = `font-size:11px;color:${t.mist};margin-bottom:4px;`;
			insight.createDiv({ text: `你与${node.label}的连接正在发生变化——ta在你的世界里出现了${node.totalMentions}次。` })
				.style.cssText = `font-size:12px;color:${t.textSecondary};line-height:1.5;`;
		}
	}
}
