// ============================================================
// 镜像 · 日记画像系统 — 关系图「人物待确认」轻量面板
// ------------------------------------------------------------
// 纯 DOM 渲染（不依赖 obsidian 扩展方法），配色全部走 styles.css 的
// .mirror-scope 变量；只做展示与把人工决定交给上层持久化。
// ============================================================

import type { IdentityDecision, IdentityResolution, PendingIdentityCase, PluginData } from './types';
import {
	getIdentityLabelForPerson,
	getKnownIdentityPeople,
	getUnresolvedIdentityCases,
	isPronounName,
} from './identity';

export interface IdentityPanelCallbacks {
	onDecide: (decision: IdentityDecision) => void;
	onClose?: () => void;
}

const RESOLUTION_LABELS: Record<IdentityResolution, string> = {
	match: '匹配',
	new: '新人',
	uncertain: '不确定',
	ambiguous: '多义',
};

const REASON_LABELS: Record<string, string> = {
	confirmed_alias: '已确认别名',
	name_match: '同名',
	identity_clues: '身份线索相近',
	no_candidate: '暂无匹配人物',
	clue_conflict: '线索冲突',
	multiple_candidates: '存在多个候选',
	same_name_collision: '同名多人',
	multi_person_pronoun: '代词指代多人',
};

const CONFLICT_LABELS: Record<string, string> = {
	relation_conflict: '关系线索不一致',
	affiliation_conflict: '学校/单位线索不一致',
	gender_conflict: '性别线索不一致',
};

function describeReasons(codes: string[], labels: Record<string, string>): string {
	const names = codes
		.map((code) => labels[code] || code)
		.filter((name, index, arr) => name && arr.indexOf(name) === index);
	return names.join('、');
}

function createNode(doc: Document, tag: string, className?: string, text?: string): HTMLElement {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function createButton(
	doc: Document,
	text: string,
	className: string,
	action: string,
	caseId: string,
	onClick: () => void,
): HTMLButtonElement {
	const button = doc.createElement('button');
	button.className = className;
	button.textContent = text;
	button.setAttribute('type', 'button');
	button.setAttribute('data-action', action);
	button.setAttribute('data-case-id', caseId);
	button.addEventListener('click', (event) => {
		event?.preventDefault?.();
		event?.stopPropagation?.();
		onClick();
	});
	return button;
}

function renderCaseCard(
	doc: Document,
	data: PluginData,
	kase: PendingIdentityCase,
	callbacks: IdentityPanelCallbacks,
): HTMLElement {
	const card = createNode(doc, 'div', `mirror-pending-case${kase.status === 'uncertain' ? ' is-uncertain' : ''}`);
	card.setAttribute('data-case-id', kase.id);
	card.setAttribute('data-resolution', kase.resolution);

	const meta = createNode(doc, 'div', 'mirror-pending-meta');
	meta.appendChild(createNode(doc, 'span', 'mirror-pending-date', kase.date));
	meta.appendChild(createNode(doc, 'span', `mirror-pending-tag is-${kase.resolution}`, RESOLUTION_LABELS[kase.resolution]));
	if (kase.status === 'uncertain') {
		meta.appendChild(createNode(doc, 'span', 'mirror-pending-tag is-deferred', '暂不确定'));
	}
	card.appendChild(meta);

	const titleText = kase.isPronoun ? `代词指代：${kase.surface}` : `${kase.surface}`;
	card.appendChild(createNode(doc, 'div', 'mirror-pending-title', titleText));
	if (kase.interaction) {
		card.appendChild(createNode(doc, 'div', 'mirror-pending-interaction', `互动：${kase.interaction}`));
	}
	if (kase.references.length > 0) {
		const refs = kase.references
			.map((ref) => `${ref.pronoun} → ${ref.resolvesTo.join('、')}`)
			.join('；');
		card.appendChild(createNode(doc, 'div', 'mirror-pending-refs', `篇内指代：${refs}`));
	}

	const quote = createNode(doc, 'div', 'mirror-pending-quote');
	quote.appendChild(createNode(doc, 'span', 'mirror-pending-quote-label', '原文'));
	quote.appendChild(createNode(doc, 'span', 'mirror-pending-quote-text', kase.evidence));
	card.appendChild(quote);

	const reasonText = describeReasons(kase.reasons, REASON_LABELS);
	if (reasonText) {
		card.appendChild(createNode(doc, 'div', 'mirror-pending-reason', `判定：${reasonText}`));
	}

	const actionRow = createNode(doc, 'div', 'mirror-pending-actions');

	const candidates = kase.candidates;
	if (candidates.length > 0) {
		const candidateList = createNode(doc, 'div', 'mirror-pending-candidates');
		for (const candidate of candidates) {
			const row = createNode(
				doc,
				'div',
				`mirror-pending-candidate${candidate.conflict ? ' is-conflict' : ''}`,
			);
			const label = getIdentityLabelForPerson(data, candidate.personId) || candidate.name;
			const info = createNode(doc, 'div', 'mirror-pending-candidate-info');
			info.appendChild(createNode(doc, 'span', 'mirror-pending-candidate-name', label));
			const candidateReasons = describeReasons(candidate.reasons, REASON_LABELS);
			if (candidateReasons) {
				info.appendChild(createNode(doc, 'span', 'mirror-pending-candidate-reason', candidateReasons));
			}
			if (candidate.conflict && candidate.conflictReasons.length > 0) {
				const conflictText = describeReasons(candidate.conflictReasons, CONFLICT_LABELS);
				info.appendChild(createNode(doc, 'span', 'mirror-pending-candidate-conflict', `冲突：${conflictText}`));
			}
			row.appendChild(info);
			const confirmBtn = createButton(
				doc,
				`确认「${label}」`,
				'mirror-btn-primary mirror-pending-confirm',
				'confirm-candidate',
				kase.id,
				() => callbacks.onDecide({ caseId: kase.id, action: 'confirm', personId: candidate.personId }),
			);
			confirmBtn.setAttribute('data-person-id', candidate.personId);
			row.appendChild(confirmBtn);
			candidateList.appendChild(row);
		}
		card.appendChild(candidateList);
	}

	if (kase.resolution === 'new' && !kase.isPronoun) {
		const newBtn = createButton(
			doc,
			`确认新人物「${kase.surface}」`,
			'mirror-btn-primary mirror-pending-confirm-new',
			'confirm-new',
			kase.id,
			() => callbacks.onDecide({ caseId: kase.id, action: 'new' }),
		);
		card.appendChild(newBtn);
	}

	if (kase.isPronoun && candidates.length === 0) {
		card.appendChild(
			createNode(doc, 'div', 'mirror-pending-hint', '代词只做篇内指代，不新建人物，也不写入确认别名。'),
		);
	}

	const otherBox = createNode(doc, 'div', 'mirror-pending-other');

	const otherToggle = createButton(
		doc,
		'选择其他人物',
		'mirror-btn-secondary mirror-pending-other-toggle',
		'toggle-other',
		kase.id,
		() => {
			const open = !otherBox.className.includes('is-open');
			otherBox.className = open ? 'mirror-pending-other is-open' : 'mirror-pending-other';
			otherToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
		},
	);
	otherToggle.setAttribute('aria-expanded', 'false');
	actionRow.appendChild(otherToggle);

	const deferBtn = createButton(
		doc,
		'暂不确定',
		'mirror-btn-secondary mirror-pending-defer',
		'uncertain',
		kase.id,
		() => callbacks.onDecide({ caseId: kase.id, action: 'uncertain' }),
	);
	actionRow.appendChild(deferBtn);
	card.appendChild(actionRow);

	const select = doc.createElement('select');
	select.className = 'mirror-pending-select';
	const placeholder = doc.createElement('option');
	placeholder.value = '';
	placeholder.textContent = '选择人物…';
	select.appendChild(placeholder);
	for (const option of getKnownIdentityPeople(data)) {
		const opt = doc.createElement('option');
		opt.value = option.id;
		opt.textContent = option.label;
		select.appendChild(opt);
	}
	if (!kase.isPronoun && !isPronounName(kase.surface)) {
		const createOpt = doc.createElement('option');
		createOpt.value = '__new__';
		createOpt.textContent = `新建人物「${kase.surface}」`;
		select.appendChild(createOpt);
	}
	otherBox.appendChild(select);
	const chooseBtn = createButton(
		doc,
		'确定',
		'mirror-btn-secondary mirror-pending-choose',
		'choose-other',
		kase.id,
		() => {
			const value = select.value;
			if (!value) return;
			if (value === '__new__') callbacks.onDecide({ caseId: kase.id, action: 'new' });
			else callbacks.onDecide({ caseId: kase.id, action: 'other', personId: value });
		},
	);
	otherBox.appendChild(chooseBtn);
	card.appendChild(otherBox);

	return card;
}

/**
 * 渲染人物待确认面板：
 * - 显示来源日期与日记原文证据；
 * - 区分 匹配 / 新人 / 不确定 / 多义；
 * - 支持 确认候选 / 确认新人物 / 选择其他人物 / 暂不确定。
 */
export function renderIdentityPendingPanel(
	container: HTMLElement,
	data: PluginData,
	callbacks: IdentityPanelCallbacks,
): void {
	const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
	if (!doc) return;
	container.textContent = '';

	const header = createNode(doc, 'div', 'mirror-pending-header');
	header.appendChild(createNode(doc, 'div', 'mirror-pending-title-main', '人物待确认'));
	if (callbacks.onClose) {
		const closeBtn = createButton(doc, '关闭', 'mirror-pending-close', 'close', '', callbacks.onClose);
		header.appendChild(closeBtn);
	}
	container.appendChild(header);
	container.appendChild(
		createNode(doc, 'div', 'mirror-pending-subtitle', '确认后才会写入人物档案、确认别名与关系历史；代词不会成为别名。'),
	);

	const cases = getUnresolvedIdentityCases(data);
	if (cases.length === 0) {
		container.appendChild(createNode(doc, 'div', 'mirror-pending-empty', '暂无待确认的人物线索。'));
		return;
	}

	const list = createNode(doc, 'div', 'mirror-pending-list');
	for (const kase of cases) {
		list.appendChild(renderCaseCard(doc, data, kase, callbacks));
	}
	container.appendChild(list);
}
