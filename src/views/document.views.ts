import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';
import { Branch } from '../libs/types/branch';
import { Member } from '../libs/types/member';
import { EmployeeDocument } from '../schema/EmployeeDocument.model';
import { daysLeft, DOC_KINDS, docDateText, DocKind, docState, DocState, seoulToday } from '../libs/utils/documents';

const ICONS: Record<DocState, string> = { missing: '➖', valid: '✅', soon: '⚠️', expired: '❌' };
const KIND_ICONS: Record<DocKind, string> = { ID_CARD: '🪪', WORK_PERMIT: '📄', HEALTH: '🩺' };

export const docKindName = (lang: Lang, kind: DocKind) => t(lang, `doc.kind.${kind}`);

// "valid until 31.12.2027", "ends 05.01.2027 (4 days left)", "expired on …", "not added"
export function docStatusText(lang: Lang, doc: EmployeeDocument | undefined, today: Date = seoulToday()): string {
    const state = docState(doc?.expiresAt, today);
    if (!doc || state === 'missing') return t(lang, 'doc.st.missing');
    const date = docDateText(doc.expiresAt);
    if (state === 'soon') return t(lang, 'doc.st.soon', { date, n: daysLeft(doc.expiresAt, today) });
    return t(lang, state === 'expired' ? 'doc.st.expired' : 'doc.st.valid', { date });
}

function statusLines(lang: Lang, docs: EmployeeDocument[], today: Date): string {
    return DOC_KINDS.map(kind => {
        const doc = docs.find(d => d.kind === kind);
        return `${ICONS[docState(doc?.expiresAt, today)]} ${docKindName(lang, kind)}: ${docStatusText(lang, doc, today)}`;
    }).join('\n');
}

// the employee's own papers, with a button for each
export function myDocsView(lang: Lang, docs: EmployeeDocument[], today: Date = seoulToday()) {
    const keyboard = new InlineKeyboard();
    for (const kind of DOC_KINDS) keyboard.text(docKindName(lang, kind), `dc_m:${kind}`).row();
    return { text: t(lang, 'doc.myTitle', { list: statusLines(lang, docs, today) }), keyboard };
}

// one of their papers, already stored: replace it or go back
export function myDocView(lang: Lang, kind: DocKind, doc: EmployeeDocument, today: Date = seoulToday()) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'doc.btnReplace'), `dc_u:${kind}`).row()
        .text(t(lang, 'doc.btnBack'), 'dc_h');
    return { text: `${docKindName(lang, kind)}\n${docStatusText(lang, doc, today)}`, keyboard };
}

export function docAskView(lang: Lang, kind: DocKind, part: 'front' | 'back' | 'file' | 'date') {
    const keyboard = new InlineKeyboard().text(t(lang, 'common.cancel'), 'dc_x');
    const name = docKindName(lang, kind);
    const text = part === 'front' ? t(lang, 'doc.ask.front')
        : part === 'back' ? t(lang, 'doc.ask.back')
        : part === 'file' ? t(lang, 'doc.ask.file', { kind: name })
        : t(lang, 'doc.askDate', { kind: name });
    return { text, keyboard };
}

// boss / admin: whose papers to look at
export function docBranchPickerView(lang: Lang, branches: Branch[]) {
    const keyboard = new InlineKeyboard();
    for (const b of [...branches].sort((a, b) => a.name.localeCompare(b.name))) keyboard.text(b.name, `dc_b:${b._id}`).row();
    keyboard.text(t(lang, 'doc.btnDrivers'), 'dc_b:drivers');
    return { text: t(lang, 'doc.pickBranch'), keyboard };
}

// everyone of a branch (or the drivers) with a mark for each paper; tap a name to see the files
export function docListView(lang: Lang, group: string, members: Member[], docs: EmployeeDocument[], today: Date = seoulToday()) {
    const keyboard = new InlineKeyboard();
    const lines = [...members].sort((a, b) => a.name.localeCompare(b.name)).map(m => {
        const mine = docs.filter(d => d.memberId.equals(m._id));
        const marks = DOC_KINDS.map(kind => `${KIND_ICONS[kind]}${ICONS[docState(mine.find(d => d.kind === kind)?.expiresAt, today)]}`).join(' ');
        keyboard.text(m.name, `dc_v:${m._id}`).row();
        return `${m.name}: ${marks}`;
    });
    const text = t(lang, 'doc.listTitle', { group, list: lines.join('\n') || t(lang, 'doc.noPeople') });
    return { text: text.slice(0, 4000), keyboard };
}

export function docMemberView(lang: Lang, member: Member, docs: EmployeeDocument[], today: Date = seoulToday()) {
    return t(lang, 'doc.viewTitle', { name: member.name, list: statusLines(lang, docs, today) });
}
