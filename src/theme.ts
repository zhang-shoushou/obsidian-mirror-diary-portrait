// ============================================================
// 镜像 · 日记画像系统 — 主题感知颜色工具
// 所有色值只定义在 styles.css 的 .mirror-scope 日/夜变量中，
// JS 只读取当前主题变量，不内置任何色板。
// ============================================================

export interface ThemeColors {
	bgPrimary: string;
	bgCard: string;
	bgTertiary: string;
	border: string;
	textPrimary: string;
	textSecondary: string;
	textMuted: string;
	/** 松绿：操作 / 正向 / 坚持 */
	pine: string;
	/** 杏陶：待核对 / 待执行 */
	apricot: string;
	/** 雾蓝：低落 / 内化 */
	mist: string;
	/** 莓红：紧张 / 转折 */
	berry: string;
	/** 强调色填充上的前景文字 */
	onAccent: string;
}

const CSS_VARS: Record<keyof ThemeColors, string> = {
	bgPrimary: '--mirror-bg',
	bgCard: '--mirror-paper',
	bgTertiary: '--mirror-surface-muted',
	border: '--mirror-divider',
	textPrimary: '--mirror-text',
	textSecondary: '--mirror-text-secondary',
	textMuted: '--mirror-text-secondary',
	pine: '--mirror-pine',
	apricot: '--mirror-apricot',
	mist: '--mirror-mist',
	berry: '--mirror-berry',
	onAccent: '--mirror-on-accent',
};

let probeEl: HTMLElement | null = null;

/** 插件卸载时移除隐藏的主题探针，避免在 document.body 留下常驻节点 */
export function destroyThemeProbe(): void {
	if (probeEl) {
		probeEl.remove();
		probeEl = null;
	}
}

function resolveScopeElement(): HTMLElement | null {
	if (typeof activeDocument === 'undefined' || !activeDocument?.body) return null;
	const existing = activeDocument.querySelector<HTMLElement>('.mirror-scope');
	if (existing && existing.style) return existing;
	if (!probeEl || !probeEl.isConnected) {
		probeEl = activeDocument.createDiv({
			cls: 'mirror-scope mirror-theme-probe',
			attr: { 'aria-hidden': 'true' },
		});
		activeDocument.body.appendChild(probeEl);
	}
	return probeEl;
}

export function getTheme(): ThemeColors {
	const el = resolveScopeElement();
	const view = el?.ownerDocument?.defaultView;
	const computed = el && view ? view.getComputedStyle(el) : null;
	const theme = {} as ThemeColors;
	for (const key of Object.keys(CSS_VARS) as Array<keyof ThemeColors>) {
		const varName = CSS_VARS[key];
		const value = computed?.getPropertyValue(varName).trim() ?? '';
		// 样式表尚未加载时退回 CSS 变量表达式，仍然不引入 JS 硬编码色值
		theme[key] = value || `var(${varName})`;
	}
	return theme;
}

/** 情绪色：松绿=正向，雾蓝=低落，莓红=紧张，杏陶=待核对/惊讶 */
export function emotionColor(emotion: string, theme: ThemeColors): string {
	switch (emotion) {
		case 'joy':
		case 'hope':
			return theme.pine;
		case 'sadness':
		case 'disappointment':
		case 'calm':
		case 'exhaustion':
			return theme.mist;
		case 'anger':
		case 'fear':
		case 'anxiety':
		case 'complex':
		case 'disgust':
			return theme.berry;
		case 'surprise':
			return theme.apricot;
		default:
			return theme.textMuted;
	}
}

/** 关系色：与情绪色同一套语义 */
export function relationColor(emotion: string, theme: ThemeColors): string {
	switch (emotion) {
		case 'joy':
		case 'hope':
			return theme.pine;
		case 'sadness':
		case 'disappointment':
		case 'calm':
		case 'exhaustion':
			return theme.mist;
		case 'anger':
		case 'fear':
		case 'anxiety':
		case 'complex':
		case 'disgust':
			return theme.berry;
		case 'surprise':
			return theme.apricot;
		default:
			return theme.mist;
	}
}

/** 规训色：坚持=松绿，反复未执行=杏陶，已内化=雾蓝 */
export function disciplineColor(status: string, theme: ThemeColors): string {
	switch (status) {
		case 'persisting':
			return theme.pine;
		case 'repeated_unexecuted':
			return theme.apricot;
		case 'internalized':
			return theme.mist;
		default:
			return theme.textMuted;
	}
}
