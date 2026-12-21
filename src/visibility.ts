// ============================================================
// 镜像 · 日记画像系统 — 视图可见性门控
// 隐藏/折叠/后台标签页里的视图不随数据刷新重绘，
// 等到真正可见（IntersectionObserver 命中）时再补一次渲染。
// ============================================================

export function isElementVisible(el: HTMLElement | null): boolean {
	if (!el || !el.isConnected) return false;
	const win = el.ownerDocument?.defaultView;
	if (win) {
		const style = win.getComputedStyle(el);
		if (style.display === 'none' || style.visibility === 'hidden') return false;
	}
	if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
	const rect = el.getBoundingClientRect();
	return rect.width > 0 || rect.height > 0;
}

export class ViewRenderGate {
	private dirty = false;
	private observer: IntersectionObserver | null = null;

	constructor(
		private getContainer: () => HTMLElement | null,
		private render: () => void,
	) {}

	/** 替换原来的「有更新就 render」：不可见时只记脏标记。 */
	requestRender(): void {
		const el = this.getContainer();
		if (isElementVisible(el)) {
			this.dirty = false;
			this.render();
			return;
		}
		this.dirty = true;
		if (typeof IntersectionObserver === 'undefined' || !el) {
			// 极老环境没有观察器时退回立即渲染，保证功能不丢
			this.dirty = false;
			this.render();
			return;
		}
		this.ensureObserver(el);
	}

	private ensureObserver(el: HTMLElement): void {
		if (this.observer) return;
		const observer = new IntersectionObserver((entries) => {
			if (!this.dirty) return;
			if (!entries.some(entry => entry.isIntersecting)) return;
			if (!isElementVisible(this.getContainer())) return;
			this.dirty = false;
			this.render();
		});
		this.observer = observer;
		observer.observe(el);
	}

	destroy(): void {
		this.observer?.disconnect();
		this.observer = null;
		this.dirty = false;
	}
}
