import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';
import { Member } from '../libs/types/member';
import { MemberType } from '../libs/enums/member.enum';
import { Advance } from '../schema/Advance.model';
import { formatMoney } from '../libs/utils/payrollChart';
import { hasPendingRepayment, paidOf, remainingOf, seoulDate } from '../libs/utils/advanceMath';

const reasonOf = (lang: Lang, reason?: string) => reason?.trim() || t(lang, 'adv.noReason');

// manager, step 1: which employee
export function advanceEmployeePickerView(lang: Lang, members: Member[]) {
    const keyboard = new InlineKeyboard();
    for (const m of members) keyboard.text(m.name, `adv_e:${m._id}`).row();
    keyboard.text(t(lang, 'common.cancel'), 'adv_x');
    return { text: t(lang, 'adv.pickEmployee'), keyboard };
}

// manager, step 2: which boss
export function advanceBossPickerView(lang: Lang, employeeName: string, bosses: Member[]) {
    const keyboard = new InlineKeyboard();
    // bosses first, then admins, each marked so the manager knows whom they are asking
    const ordered = [...bosses].sort((a, b) => Number(a.type === MemberType.ADMIN) - Number(b.type === MemberType.ADMIN) || a.name.localeCompare(b.name));
    for (const b of ordered) keyboard.text(t(lang, b.type === MemberType.ADMIN ? 'adv.optAdmin' : 'adv.optBoss', { name: b.name }), `adv_b:${b._id}`).row();
    keyboard.text(t(lang, 'common.cancel'), 'adv_x');
    return { text: t(lang, 'adv.pickBoss', { name: employeeName }), keyboard };
}

export function advanceReasonView(lang: Lang) {
    const keyboard = new InlineKeyboard().text(t(lang, 'adv.skip'), 'adv_skip').text(t(lang, 'common.cancel'), 'adv_x');
    return { text: t(lang, 'adv.askReason'), keyboard };
}

export function advanceConfirmView(lang: Lang, d: { name: string; boss: string; amount: number; reason?: string }) {
    const keyboard = new InlineKeyboard().text(t(lang, 'adv.send'), 'adv_send').text(t(lang, 'common.cancel'), 'adv_x');
    const text = t(lang, 'adv.confirm', { name: d.name, boss: d.boss, amount: formatMoney(d.amount), reason: reasonOf(lang, d.reason) });
    return { text, keyboard };
}

// the boss is asked to give the advance
export function advanceBossAskView(lang: Lang, advance: Advance, d: { manager: string; branch: string; name: string }) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'adv.btnAccept'), `adv_ok:${advance._id}`)
        .text(t(lang, 'adv.btnReject'), `adv_no:${advance._id}`);
    const text = t(lang, 'adv.bossAsk', { manager: d.manager, branch: d.branch, name: d.name, amount: formatMoney(advance.amount), reason: reasonOf(lang, advance.reason) });
    return { text, keyboard };
}

// the employee said the money did not arrive: the boss can send the proof again
export function advanceDisputedView(lang: Lang, advance: Advance, name: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'adv.btnResend'), `adv_ok:${advance._id}`);
    return { text: t(lang, 'adv.bossDisputed', { name, amount: formatMoney(advance.amount) }), keyboard };
}

// sent with the boss's proof: did the money arrive?
export function advanceReceivedAskView(lang: Lang, advance: Advance, boss: string) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'adv.btnReceived'), `adv_rcv:${advance._id}:1`)
        .text(t(lang, 'adv.btnNotReceived'), `adv_rcv:${advance._id}:0`);
    return { text: t(lang, 'adv.empAsk', { boss, amount: formatMoney(advance.amount), reason: reasonOf(lang, advance.reason) }), keyboard };
}

// one button per advance still owed: 📤 the ones this person owes, 📥 the ones they gave
export function advanceListView(lang: Lang, owe: Advance[], lent: Advance[], names: Map<string, string>) {
    const keyboard = new InlineKeyboard();
    for (const a of owe) {
        keyboard.text(t(lang, 'adv.rowOwe', { boss: names.get(a.bossId.toString()) ?? '—', remaining: formatMoney(remainingOf(a)) }), `adv_v:${a._id}`).row();
    }
    for (const a of lent) {
        const waiting = hasPendingRepayment(a.repayments) ? ' ⏳' : '';
        keyboard.text(t(lang, 'adv.rowLent', { name: names.get(a.memberId.toString()) ?? '—', remaining: formatMoney(remainingOf(a)) }) + waiting, `adv_v:${a._id}`).row();
    }
    const lines = [t(lang, 'adv.listTitle')];
    if (owe.length) lines.push(t(lang, 'adv.legendOwe'));
    if (lent.length) lines.push(t(lang, 'adv.legendLent'), '', ...lenderOverview(lang, lent, names));
    return { text: lines.join('\n').slice(0, 4000), keyboard };
}

// for the boss who lent: how much is still owed to them, who has paid nothing yet and who still owes a part
function lenderOverview(lang: Lang, lent: Advance[], names: Map<string, string>): string[] {
    const name = (a: Advance) => names.get(a.memberId.toString()) ?? '—';
    const since = (a: Advance) => seoulDate(a.receivedAt ?? a.createdAt);
    const unpaid = lent.filter(a => paidOf(a.repayments) === 0);
    const part = lent.filter(a => paidOf(a.repayments) > 0);
    const total = lent.reduce((sum, a) => sum + remainingOf(a), 0);
    const people = new Set(lent.map(a => a.memberId.toString())).size;

    const lines = [t(lang, 'adv.lentTotal', { total: formatMoney(total), n: people })];
    if (unpaid.length) {
        lines.push('', t(lang, 'adv.lentUnpaidTitle', { n: unpaid.length }));
        for (const a of unpaid) lines.push(t(lang, 'adv.lentUnpaidLine', { name: name(a), amount: formatMoney(a.amount), date: since(a) }));
    }
    if (part.length) {
        lines.push('', t(lang, 'adv.lentPartTitle', { n: part.length }));
        for (const a of part) {
            lines.push(t(lang, 'adv.lentPartLine', { name: name(a), paid: formatMoney(paidOf(a.repayments)), amount: formatMoney(a.amount), remaining: formatMoney(remainingOf(a)) }));
        }
    }
    return lines;
}

// one advance with its payments; the employee can pay, the boss can check a waiting payment
export function advanceDetailView(lang: Lang, advance: Advance, d: { name: string; boss: string; isBorrower: boolean; isLender: boolean }) {
    const lines = [t(lang, 'adv.detail', {
        name: d.name, boss: d.boss, date: seoulDate(advance.receivedAt ?? advance.createdAt),
        amount: formatMoney(advance.amount), paid: formatMoney(paidOf(advance.repayments)), remaining: formatMoney(remainingOf(advance)),
    })];
    if (advance.reason) lines.push(t(lang, 'adv.detailReason', { reason: advance.reason }));
    if (advance.repayments.length) {
        lines.push('', t(lang, 'adv.historyTitle'));
        for (const r of advance.repayments) {
            lines.push(t(lang, 'adv.historyLine', { date: seoulDate(r.createdAt), amount: formatMoney(r.amount), status: t(lang, `adv.st.${r.status}`) }));
        }
    }
    const pending = hasPendingRepayment(advance.repayments);
    if (pending && d.isBorrower) lines.push('', t(lang, 'adv.pendingNote', { boss: d.boss }));

    const keyboard = new InlineKeyboard();
    if (advance.status === 'ACTIVE' && d.isBorrower && !pending) keyboard.text(t(lang, 'adv.btnPay'), `adv_p:${advance._id}`).row();
    if (advance.status === 'ACTIVE' && d.isLender && pending) keyboard.text(t(lang, 'adv.btnCheckPayment'), `adv_c:${advance._id}`).row();
    keyboard.text(t(lang, 'bs.backShort'), 'adv_l');
    return { text: lines.join('\n').slice(0, 4000), keyboard };
}

export function advancePayAmountView(lang: Lang, advance: Advance, boss: string) {
    const remaining = formatMoney(remainingOf(advance));
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'adv.payAll', { remaining }), `adv_pa:${advance._id}`).row()
        .text(t(lang, 'common.cancel'), 'adv_x');
    return { text: t(lang, 'adv.askPayAmount', { boss, remaining }), keyboard };
}

// sent with the employee's proof: did the boss get the repayment?
export function advanceRepaymentAskView(lang: Lang, advance: Advance, repaymentId: string, name: string) {
    const repayment = advance.repayments.find(r => r._id.toString() === repaymentId)!;
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'adv.btnAccept'), `adv_ra:${advance._id}:${repaymentId}`)
        .text(t(lang, 'adv.btnReject'), `adv_rr:${advance._id}:${repaymentId}`);
    const text = t(lang, 'adv.bossPayAsk', {
        name, amount: formatMoney(repayment.amount), total: formatMoney(advance.amount),
        left: formatMoney(Math.max(0, remainingOf(advance) - repayment.amount)),
    });
    return { text, keyboard };
}
