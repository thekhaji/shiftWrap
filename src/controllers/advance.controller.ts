import { Api, Bot, InlineKeyboard, Keyboard } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import AdvanceService from '../models/Advance.service';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import { Member } from '../libs/types/member';
import { MemberStatus } from '../libs/enums/member.enum';
import { Advance, Proof } from '../schema/Advance.model';
import { hasManagerPermission, hasSalaryAccess } from '../libs/utils/permission';
import { allLabels, DEFAULT_LANG, Lang, t } from '../libs/i18n';
import { formatMoney } from '../libs/utils/payrollChart';
import { parseAmount, remainingOf, hasPendingRepayment } from '../libs/utils/advanceMath';
import {
    advanceBossAskView, advanceBossPickerView, advanceConfirmView, advanceDetailView, advanceDisputedView,
    advanceEmployeePickerView, advanceListView, advancePayAmountView, advanceReasonView, advanceReceivedAskView,
    advanceRepaymentAskView, backToMenuView,
} from '../views/index';

const advanceService = new AdvanceService();
const memberService = new MemberService();
const branchService = new BranchService();

const MAX_TEXT = 500;
const langOf = (m: Member): Lang => m.language ?? DEFAULT_LANG;
const money = formatMoney;

// main manager of a branch (the assistant never sees pay)
const canRequest = (m: Member | null): m is Member => !!m && hasManagerPermission(m) && hasSalaryAccess(m);

// the bosses (and admins) a manager can ask
async function lenders(): Promise<Member[]> {
    return (await memberService.getBossesAndAdmins())
        .filter(m => m.status !== MemberStatus.BLOCK && m.status !== MemberStatus.INACTIVE)
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function menuKeyboard(member: Member): Promise<Keyboard> {
    return (await backToMenuView(member)).keyboard;
}

// a message to someone else; a blocked bot must not break the flow of the person tapping
async function notify(api: Api, member: Member | null, text: string, reply_markup?: InlineKeyboard | Keyboard) {
    if (!member) return;
    await api.sendMessage(member.telegramId, text.slice(0, 4000), { reply_markup })
        .catch((err) => console.error(`advance notice to ${member.telegramId} failed: ${err.description ?? err.message}`));
}

// the proof travels as it came: a photo, a file or words
async function sendProof(api: Api, member: Member | null, proof: Proof, caption: string, reply_markup?: InlineKeyboard) {
    if (!member) return;
    const chat = member.telegramId;
    const note = proof.text ? `\n\n${t(langOf(member), 'adv.proofText', { text: proof.text })}` : '';
    const full = `${caption}${note}`;
    const send = proof.kind === 'PHOTO' && full.length <= 1024
        ? api.sendPhoto(chat, proof.fileId!, { caption: full, reply_markup })
        : proof.kind === 'DOCUMENT' && full.length <= 1024
            ? api.sendDocument(chat, proof.fileId!, { caption: full, reply_markup })
            : (async () => {
                // too long for a caption: the file first, then the text with the buttons
                if (proof.kind === 'PHOTO') await api.sendPhoto(chat, proof.fileId!);
                if (proof.kind === 'DOCUMENT') await api.sendDocument(chat, proof.fileId!);
                return api.sendMessage(chat, full.slice(0, 4000), { reply_markup });
            })();
    await Promise.resolve(send).catch((err) => console.error(`advance proof to ${chat} failed: ${err.description ?? err.message}`));
}

function proofFrom(ctx: MyContext): Proof | null {
    const msg = ctx.message;
    if (!msg) return null;
    const at = new Date();
    const caption = msg.caption?.trim().slice(0, MAX_TEXT) || undefined;
    if (msg.photo?.length) return { kind: 'PHOTO', fileId: msg.photo[msg.photo.length - 1].file_id, text: caption, at };
    if (msg.document) return { kind: 'DOCUMENT', fileId: msg.document.file_id, text: caption, at };
    const text = msg.text?.trim();
    if (text && text.length <= MAX_TEXT) return { kind: 'TEXT', text, at };
    return null;
}

// names of everyone an advance mentions, in one query
async function namesFor(advances: Advance[]): Promise<Map<string, string>> {
    const ids = advances.flatMap(a => [a.memberId, a.bossId, a.requestedBy]);
    return new Map((await memberService.getMembersByIds(ids)).map(m => [m._id.toString(), m.name]));
}

async function people(advance: Advance) {
    const [employee, boss, manager] = await Promise.all([
        memberService.getMemberById(advance.memberId),
        memberService.getMemberById(advance.bossId),
        memberService.getMemberById(advance.requestedBy),
    ]);
    return { employee, boss, manager };
}

// what the boss finds under "🔔 Requests": requests to answer, money that did not arrive, repayments to check
export async function sendAdvanceWaiting(api: Api, boss: Member): Promise<number> {
    const waiting = await advanceService.getWaitingForBoss(boss._id);
    await sendWaitingToBoss(api, boss, waiting, false);
    return waiting.length;
}

// the same message the boss first got, with its buttons; a reminder says so on top
async function sendWaitingToBoss(api: Api, boss: Member, waiting: Advance[], reminder: boolean) {
    if (waiting.length === 0) return;
    const lang = langOf(boss);
    const names = await namesFor(waiting);
    const branches = new Map((await branchService.getAllBranches()).map(b => [b._id.toString(), b.name]));
    const top = reminder ? `${t(lang, 'adv.reminder')}\n\n` : '';
    for (const a of waiting) {
        const name = names.get(a.memberId.toString()) ?? '—';
        if (a.status === 'REQUESTED') {
            const view = advanceBossAskView(lang, a, { manager: names.get(a.requestedBy.toString()) ?? '—', branch: branches.get(a.branchId.toString()) ?? '', name });
            await notify(api, boss, top + view.text, view.keyboard);
        } else if (a.status === 'DISPUTED') {
            const view = advanceDisputedView(lang, a, name);
            await notify(api, boss, top + view.text, view.keyboard);
        } else {
            const r = a.repayments.find(x => x.status === 'PENDING');
            if (!r) continue;
            const view = advanceRepaymentAskView(lang, a, r._id.toString(), name);
            await sendProof(api, boss, r.proof, top + view.text, view.keyboard);
        }
    }
}

const REMIND_CHECK_MS = 30 * 60 * 1000;
const REMIND_AFTER_MS = 24 * 60 * 60 * 1000;

// A boss who has not answered a request or a repayment is told again every 24 hours, until they answer.
export function startAdvanceReminders(bot: Bot<MyContext>) {
    async function run() {
        try {
            const due = await advanceService.claimDueReminders(new Date(Date.now() - REMIND_AFTER_MS));
            for (const a of due) {
                const boss = await memberService.getMemberById(a.bossId);
                if (boss) await sendWaitingToBoss(bot.api, boss, [a], true);
            }
        } catch (err) {
            console.error('advance reminder run failed:', err);
        }
    }
    run();
    setInterval(run, REMIND_CHECK_MS).unref();
}

export function advanceController(bot: Bot<MyContext>) {

    async function actorOf(ctx: MyContext): Promise<Member | null> {
        return ctx.from ? memberService.getMemberByTelegramId(ctx.from.id) : null;
    }

    async function expired(ctx: MyContext) {
        ctx.session.advance = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'adv.expired'), show_alert: true });
    }

    async function done(ctx: MyContext) {
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'adv.alreadyDone'), show_alert: true });
        await ctx.editMessageReplyMarkup().catch(() => {});
    }

    // ---------- 1. the manager asks a boss for an advance for one of their employees ----------

    bot.hears(allLabels('menu.requestAdvance'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (!canRequest(actor)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const members = await memberService.getActiveMembersByBranch(actor.branchId!);
        if (members.length === 0) {
            await ctx.reply(t(ctx.lang, 'adv.noEmployees'));
            return;
        }
        ctx.session.advance = { step: 'employee' };
        const view = advanceEmployeePickerView(ctx.lang, members);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery('adv_x', async (ctx) => {
        ctx.session.advance = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.deleteMessage().catch(() => {});
    });

    bot.callbackQuery(/^adv_e:/, async (ctx) => {
        const actor = await actorOf(ctx);
        if (!canRequest(actor) || ctx.session.advance?.step !== 'employee') return expired(ctx);
        const memberId = ctx.callbackQuery.data.split(':')[1];
        // callback data is client-controlled: the employee must be in the manager's branch
        const member = (await memberService.getActiveMembersByBranch(actor.branchId!)).find(m => m._id.toString() === memberId);
        if (!member) return expired(ctx);
        const bosses = await lenders();
        await ctx.answerCallbackQuery();
        if (bosses.length === 0) {
            ctx.session.advance = undefined;
            await ctx.editMessageText(t(ctx.lang, 'adv.noBosses')).catch(() => {});
            return;
        }
        ctx.session.advance = { step: 'boss', memberId };
        const view = advanceBossPickerView(ctx.lang, member.name, bosses);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^adv_b:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const state = ctx.session.advance;
        if (!canRequest(actor) || state?.step !== 'boss' || !state.memberId) return expired(ctx);
        const bossId = ctx.callbackQuery.data.split(':')[1];
        const boss = (await lenders()).find(b => b._id.toString() === bossId);
        const member = await memberService.getMemberById(new Types.ObjectId(state.memberId));
        if (!boss || !member) return expired(ctx);
        ctx.session.advance = { step: 'amount', memberId: state.memberId, bossId };
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'adv.askAmount', { boss: boss.name, name: member.name })).catch(() => {});
    });

    async function showConfirm(ctx: MyContext, asNew: boolean) {
        const s = ctx.session.advance!;
        const [member, boss] = await Promise.all([
            memberService.getMemberById(new Types.ObjectId(s.memberId)),
            memberService.getMemberById(new Types.ObjectId(s.bossId)),
        ]);
        if (!member || !boss) {
            ctx.session.advance = undefined;
            await ctx.reply(t(ctx.lang, 'adv.expired'));
            return;
        }
        s.step = 'confirm';
        const view = advanceConfirmView(ctx.lang, { name: member.name, boss: boss.name, amount: s.amount!, reason: s.reason });
        if (asNew) await ctx.reply(view.text, { reply_markup: view.keyboard });
        else await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.callbackQuery('adv_skip', async (ctx) => {
        if (ctx.session.advance?.step !== 'reason') return expired(ctx);
        await ctx.answerCallbackQuery();
        ctx.session.advance.reason = undefined;
        await showConfirm(ctx, false);
    });

    bot.callbackQuery('adv_send', async (ctx) => {
        const actor = await actorOf(ctx);
        const s = ctx.session.advance;
        if (!canRequest(actor) || s?.step !== 'confirm' || !s.memberId || !s.bossId || !s.amount) return expired(ctx);
        ctx.session.advance = undefined;   // a second tap sends nothing
        const member = (await memberService.getActiveMembersByBranch(actor.branchId!)).find(m => m._id.toString() === s.memberId);
        const boss = (await lenders()).find(b => b._id.toString() === s.bossId);
        if (!member || !boss) return expired(ctx);

        const advance = await advanceService.create({
            memberId: member._id, branchId: actor.branchId!, requestedBy: actor._id, bossId: boss._id, amount: s.amount, reason: s.reason,
        });
        const branch = await branchService.getBranchById(actor.branchId!);
        const view = advanceBossAskView(langOf(boss), advance, { manager: actor.name, branch: branch?.name ?? '', name: member.name });
        await notify(ctx.api, boss, view.text, view.keyboard);

        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'adv.requested', { boss: boss.name })).catch(() => {});
    });

    // ---------- 2. the boss accepts (and sends the money with proof) or rejects ----------

    bot.callbackQuery(/^adv_ok:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const advance = await advanceService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !advance || !advance.bossId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        if (advance.status !== 'REQUESTED' && advance.status !== 'DISPUTED') return done(ctx);
        const employee = await memberService.getMemberById(advance.memberId);
        ctx.session.advance = { step: 'sendProof', advanceId: advance._id.toString() };
        await ctx.answerCallbackQuery();
        const bank = employee?.bankName || employee?.bankAccount
            ? `\n${t(ctx.lang, 'adv.bank', { bank: employee?.bankName ?? '', account: employee?.bankAccount ?? '' })}`
            : '';
        await ctx.reply(t(ctx.lang, 'adv.askSendProof', { name: employee?.name ?? '—', amount: money(advance.amount) }) + bank);
    });

    bot.callbackQuery(/^adv_no:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const advance = await advanceService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !advance || !advance.bossId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        if (advance.status !== 'REQUESTED') return done(ctx);
        ctx.session.advance = { step: 'rejectReason', advanceId: advance._id.toString() };
        await ctx.answerCallbackQuery();
        await ctx.reply(t(ctx.lang, 'adv.askRejectReason'));
    });

    // ---------- 3. the employee confirms the money arrived (or not) ----------

    bot.callbackQuery(/^adv_rcv:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const [, id, answer] = ctx.callbackQuery.data.split(':');
        const advance = await advanceService.getById(id);
        if (!actor || !advance || !advance.memberId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        const received = answer === '1';
        const updated = await advanceService.confirmReceived(advance._id, actor._id, received);
        if (!updated) return done(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});

        const { boss, manager } = await people(updated);
        const amount = money(updated.amount);
        if (received) {
            // the Advances button appears for both of them
            await ctx.reply(t(ctx.lang, 'adv.empReceived', { button: t(ctx.lang, 'menu.advances') }), { reply_markup: await menuKeyboard(actor) });
            if (boss) await notify(ctx.api, boss, t(langOf(boss), 'adv.bossReceived', { name: actor.name, amount, button: t(langOf(boss), 'menu.advances') }), await menuKeyboard(boss));
            if (manager) await notify(ctx.api, manager, t(langOf(manager), 'adv.mgrReceived', { name: actor.name, amount, boss: boss?.name ?? '—' }));
        } else {
            await ctx.reply(t(ctx.lang, 'adv.empDisputed', { boss: boss?.name ?? '—' }));
            if (boss) {
                const view = advanceDisputedView(langOf(boss), updated, actor.name);
                await notify(ctx.api, boss, view.text, view.keyboard);
            }
            if (manager) await notify(ctx.api, manager, t(langOf(manager), 'adv.mgrDisputed', { name: actor.name, amount, boss: boss?.name ?? '—' }));
        }
    });

    // ---------- 4. "💵 Advances": only the employee and the boss of an advance still owed ----------

    async function listView(actor: Member, lang: Lang) {
        const [owe, lent] = await Promise.all([advanceService.getActiveForMember(actor._id), advanceService.getActiveForBoss(actor._id)]);
        if (owe.length === 0 && lent.length === 0) return null;
        return advanceListView(lang, owe, lent, await namesFor([...owe, ...lent]));
    }

    bot.hears(allLabels('menu.advances'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return;
        const view = await listView(actor, ctx.lang);
        if (!view) {
            // nothing owed any more: the reply also takes the button away
            await ctx.reply(t(ctx.lang, 'adv.listEmpty'), { reply_markup: await menuKeyboard(actor) });
            return;
        }
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery('adv_l', async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return ctx.answerCallbackQuery();
        await ctx.answerCallbackQuery();
        const view = await listView(actor, ctx.lang);
        if (!view) await ctx.editMessageText(t(ctx.lang, 'adv.listEmpty')).catch(() => {});
        else await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^adv_v:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const advance = await advanceService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !advance) return ctx.answerCallbackQuery();
        const isBorrower = advance.memberId.equals(actor._id);
        const isLender = advance.bossId.equals(actor._id);
        if (!isBorrower && !isLender) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        const names = await namesFor([advance]);
        await ctx.answerCallbackQuery();
        const view = advanceDetailView(ctx.lang, advance, {
            name: names.get(advance.memberId.toString()) ?? '—', boss: names.get(advance.bossId.toString()) ?? '—', isBorrower, isLender,
        });
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // the boss opens the payment that waits for them
    bot.callbackQuery(/^adv_c:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const advance = await advanceService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !advance || !advance.bossId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        const r = advance.repayments.find(x => x.status === 'PENDING');
        if (!r) return done(ctx);
        await ctx.answerCallbackQuery();
        const employee = await memberService.getMemberById(advance.memberId);
        const view = advanceRepaymentAskView(ctx.lang, advance, r._id.toString(), employee?.name ?? '—');
        await sendProof(ctx.api, actor, r.proof, view.text, view.keyboard);
    });

    // ---------- 5. the employee pays back, any part at a time ----------

    async function ownActive(ctx: MyContext, id: string) {
        const actor = await actorOf(ctx);
        const advance = await advanceService.getById(id);
        if (!actor || !advance || !advance.memberId.equals(actor._id)) return null;
        return { actor, advance };
    }

    bot.callbackQuery(/^adv_p:/, async (ctx) => {
        const own = await ownActive(ctx, ctx.callbackQuery.data.split(':')[1]);
        if (!own) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        const { advance } = own;
        if (advance.status !== 'ACTIVE') return done(ctx);
        if (hasPendingRepayment(advance.repayments)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'adv.payBusy'), show_alert: true });
        const boss = await memberService.getMemberById(advance.bossId);
        ctx.session.advance = { step: 'payAmount', advanceId: advance._id.toString() };
        await ctx.answerCallbackQuery();
        const view = advancePayAmountView(ctx.lang, advance, boss?.name ?? '—');
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    async function askPayProof(ctx: MyContext, advance: Advance, amount: number) {
        const boss = await memberService.getMemberById(advance.bossId);
        ctx.session.advance = { step: 'payProof', advanceId: advance._id.toString(), amount };
        const bank = boss?.bankName || boss?.bankAccount
            ? `\n${t(ctx.lang, 'adv.bank', { bank: boss?.bankName ?? '', account: boss?.bankAccount ?? '' })}`
            : '';
        await ctx.reply(t(ctx.lang, 'adv.askPayProof', { boss: boss?.name ?? '—', amount: money(amount) }) + bank);
    }

    // "pay all": the whole remaining amount
    bot.callbackQuery(/^adv_pa:/, async (ctx) => {
        const own = await ownActive(ctx, ctx.callbackQuery.data.split(':')[1]);
        if (!own || ctx.session.advance?.step !== 'payAmount' || ctx.session.advance.advanceId !== own.advance._id.toString()) return expired(ctx);
        if (own.advance.status !== 'ACTIVE') return done(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await askPayProof(ctx, own.advance, remainingOf(own.advance));
    });

    // ---------- 6. the boss accepts or rejects a repayment ----------

    bot.callbackQuery(/^adv_ra:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const [, id, rid] = ctx.callbackQuery.data.split(':');
        if (!actor || !Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(rid)) return ctx.answerCallbackQuery();
        const before = await advanceService.getById(id);
        if (!before || !before.bossId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        const updated = await advanceService.acceptRepayment(before._id, new Types.ObjectId(rid), actor._id);
        if (!updated) return done(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});

        const { employee, manager } = await people(updated);
        const repayment = updated.repayments.find(r => r._id.toString() === rid)!;
        const amount = money(repayment.amount);
        const total = money(updated.amount);
        const remaining = money(remainingOf(updated));
        const name = employee?.name ?? '—';

        if (updated.status === 'REPAID') {
            // the last payment: the Advances button goes away for whoever has nothing else open
            await ctx.reply(t(ctx.lang, 'adv.bossFullyRepaid', { name, total }), { reply_markup: await menuKeyboard(actor) });
            if (employee) await notify(ctx.api, employee, t(langOf(employee), 'adv.payFullyRepaid', { boss: actor.name, amount, total }), await menuKeyboard(employee));
            if (manager) await notify(ctx.api, manager, t(langOf(manager), 'adv.mgrRepaid', { name, total, boss: actor.name }));
        } else {
            await ctx.reply(t(ctx.lang, 'adv.bossPayAccepted', { name, remaining }));
            if (employee) await notify(ctx.api, employee, t(langOf(employee), 'adv.payAccepted', { boss: actor.name, amount, remaining }));
        }
    });

    bot.callbackQuery(/^adv_rr:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const [, id, rid] = ctx.callbackQuery.data.split(':');
        const advance = await advanceService.getById(id);
        if (!actor || !advance || !advance.bossId.equals(actor._id)) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        if (!advance.repayments.some(r => r._id.toString() === rid && r.status === 'PENDING')) return done(ctx);
        ctx.session.advance = { step: 'payRejectReason', advanceId: id, repaymentId: rid };
        await ctx.answerCallbackQuery();
        await ctx.reply(t(ctx.lang, 'adv.askPayRejectReason'));
    });

    // ---------- typed answers and proofs ----------

    bot.on(['message:text', 'message:photo', 'message:document'], async (ctx, next) => {
        const s = ctx.session.advance;
        if (!s || s.step === 'employee' || s.step === 'boss' || s.step === 'confirm') return next();
        const actor = await actorOf(ctx);
        if (!actor) {
            ctx.session.advance = undefined;
            return next();
        }
        const text = ctx.message.text?.trim() ?? '';
        const wantsText = s.step !== 'sendProof' && s.step !== 'payProof';
        if (wantsText && !ctx.message.text) {
            await ctx.reply(t(ctx.lang, 'adv.wantText'));
            return;
        }
        if (wantsText && s.step !== 'amount' && s.step !== 'payAmount' && (!text || text.length > MAX_TEXT)) {
            await ctx.reply(t(ctx.lang, 'adv.badText', { max: MAX_TEXT }));
            return;
        }

        // manager: the amount, then the reason
        if (s.step === 'amount') {
            if (!canRequest(actor)) { ctx.session.advance = undefined; return; }
            const amount = parseAmount(text);
            if (!amount) {
                await ctx.reply(t(ctx.lang, 'adv.badAmount'));
                return;
            }
            s.amount = amount;
            s.step = 'reason';
            const view = advanceReasonView(ctx.lang);
            await ctx.reply(view.text, { reply_markup: view.keyboard });
            return;
        }
        if (s.step === 'reason') {
            if (!canRequest(actor)) { ctx.session.advance = undefined; return; }
            s.reason = text;
            await showConfirm(ctx, true);
            return;
        }

        const advance = s.advanceId ? await advanceService.getById(s.advanceId) : null;
        if (!advance) {
            ctx.session.advance = undefined;
            await ctx.reply(t(ctx.lang, 'adv.expired'));
            return;
        }

        // boss: the proof of sending the money
        if (s.step === 'sendProof') {
            const proof = proofFrom(ctx);
            if (!proof) {
                await ctx.reply(t(ctx.lang, 'adv.badProof'));
                return;
            }
            ctx.session.advance = undefined;
            const updated = await advanceService.markSent(advance._id, actor._id, proof);
            if (!updated) {
                await ctx.reply(t(ctx.lang, 'adv.alreadyDone'));
                return;
            }
            const { employee, manager } = await people(updated);
            if (employee) {
                const view = advanceReceivedAskView(langOf(employee), updated, actor.name);
                await sendProof(ctx.api, employee, proof, view.text, view.keyboard);
            }
            if (manager) await notify(ctx.api, manager, t(langOf(manager), 'adv.mgrSent', { boss: actor.name, name: employee?.name ?? '—', amount: money(updated.amount) }));
            await ctx.reply(t(ctx.lang, 'adv.sentDone', { name: employee?.name ?? '—' }));
            return;
        }

        // boss: why the request is rejected
        if (s.step === 'rejectReason') {
            ctx.session.advance = undefined;
            const updated = await advanceService.reject(advance._id, actor._id, text);
            if (!updated) {
                await ctx.reply(t(ctx.lang, 'adv.alreadyDone'));
                return;
            }
            const { employee, manager } = await people(updated);
            if (manager) await notify(ctx.api, manager, t(langOf(manager), 'adv.mgrRejected', { boss: actor.name, name: employee?.name ?? '—', amount: money(updated.amount), reason: text }));
            await ctx.reply(t(ctx.lang, 'adv.rejectedDone'));
            return;
        }

        // employee: how much they pay now
        if (s.step === 'payAmount') {
            if (!advance.memberId.equals(actor._id) || advance.status !== 'ACTIVE') { ctx.session.advance = undefined; return; }
            const amount = parseAmount(text);
            if (!amount) {
                await ctx.reply(t(ctx.lang, 'adv.badAmount'));
                return;
            }
            const remaining = remainingOf(advance);
            if (amount > remaining) {
                await ctx.reply(t(ctx.lang, 'adv.tooMuch', { remaining: money(remaining) }));
                return;
            }
            await askPayProof(ctx, advance, amount);
            return;
        }

        // employee: the proof of the repayment
        if (s.step === 'payProof') {
            const proof = proofFrom(ctx);
            if (!proof) {
                await ctx.reply(t(ctx.lang, 'adv.badProof'));
                return;
            }
            ctx.session.advance = undefined;
            const updated = await advanceService.addRepayment(advance._id, actor._id, s.amount!, proof);
            if (!updated) {
                await ctx.reply(t(ctx.lang, hasPendingRepayment(advance.repayments) ? 'adv.payBusy' : 'adv.expired'));
                return;
            }
            const repayment = updated.repayments[updated.repayments.length - 1];
            const boss = await memberService.getMemberById(updated.bossId);
            if (boss) {
                const view = advanceRepaymentAskView(langOf(boss), updated, repayment._id.toString(), actor.name);
                await sendProof(ctx.api, boss, proof, view.text, view.keyboard);
            }
            await ctx.reply(t(ctx.lang, 'adv.paySent', { boss: boss?.name ?? '—' }));
            return;
        }

        // boss: why the repayment is rejected
        if (s.step === 'payRejectReason') {
            ctx.session.advance = undefined;
            const updated = await advanceService.rejectRepayment(advance._id, new Types.ObjectId(s.repaymentId), actor._id, text);
            if (!updated) {
                await ctx.reply(t(ctx.lang, 'adv.alreadyDone'));
                return;
            }
            const repayment = updated.repayments.find(r => r._id.toString() === s.repaymentId)!;
            const employee = await memberService.getMemberById(updated.memberId);
            if (employee) {
                await notify(ctx.api, employee, t(langOf(employee), 'adv.payRejected', {
                    boss: actor.name, amount: money(repayment.amount), reason: text, button: t(langOf(employee), 'menu.advances'),
                }));
            }
            await ctx.reply(t(ctx.lang, 'adv.bossPayRejected', { name: employee?.name ?? '—' }));
            return;
        }

        return next();
    });
}
