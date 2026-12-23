import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import ExpressService from '../models/Express.service';
import ExpressSubmissionService from '../models/ExpressSubmission.service';
import BranchService from '../models/Branch.service';
import MemberService from '../models/Member.service';
import { Member } from '../libs/types/member';
import { MemberStatus } from '../libs/enums/member.enum';
import { hasManagerPermission, isAssistant } from '../libs/utils/permission';
import { branchHasExpress, branchIsRemovedGuest } from '../libs/utils/expressAccess';
import { allLabels, DEFAULT_LANG, monthNames, t } from '../libs/i18n';
import { nowInSeoul } from '../libs/utils/time';
import {
    buildExpressSubmitFile, buildReceivedChanges, dayKey, expressSubmitMonth, isReminderDay, previousMonthOf, QtyChange,
    readExpressSubmitFile, submissionIsCurrent, submitMeta, SUBMIT_LAST_DAY,
} from '../libs/utils/expressSubmit';
import { withQty } from '../libs/utils/expressMath';

const expressService = new ExpressService();
const submissionService = new ExpressSubmissionService();
const branchService = new BranchService();
const memberService = new MemberService();

const MAX_FILE_BYTES = 5_000_000;
const MAX_LISTED = 10;
const REMIND_CHECK_MS = 30 * 60 * 1000;
const REMIND_FROM_HOUR = 10;   // Seoul time

// the main manager of a branch, or the owner of a guest restaurant (not an assistant): the one who submits
async function isMainManager(member: Member | null): Promise<boolean> {
    return !!member && member.status === MemberStatus.ACTIVE && hasManagerPermission(member) && !isAssistant(member)
        && !(await branchIsRemovedGuest(member.branchId));
}

// the main managers a branch's reminder goes to
async function mainManagersOf(branchId: Types.ObjectId): Promise<Member[]> {
    return (await memberService.getManagersByBranch(branchId)).filter(m => m.status === MemberStatus.ACTIVE && !isAssistant(m));
}

function changeLine(c: QtyChange): string {
    return `${c.date} · ${c.name}: ${c.from} → ${c.to}`;
}

function listOf(lines: string[]): string {
    const shown = lines.slice(0, MAX_LISTED);
    if (lines.length > shown.length) shown.push(`… +${lines.length - shown.length}`);
    return shown.join('\n');
}

export function expressSubmitController(bot: Bot<MyContext>) {

    async function actorOf(ctx: MyContext): Promise<Member | null> {
        return ctx.from ? memberService.getMemberByTelegramId(ctx.from.id) : null;
    }

    // the state still matches who is tapping and what can be submitted today
    async function checkState(ctx: MyContext) {
        const state = ctx.session.expressSubmit;
        const actor = await actorOf(ctx);
        if (!state || !actor || !(await isMainManager(actor)) || actor.branchId?.toString() !== state.branchId) return null;
        const open = expressSubmitMonth(nowInSeoul());
        if (!open || open.year !== state.year || open.month !== state.month) {
            ctx.session.expressSubmit = undefined;
            await ctx.reply(t(ctx.lang, 'xsub.closed', { day: SUBMIT_LAST_DAY }));
            return null;
        }
        return { state, actor, branchId: new Types.ObjectId(state.branchId) };
    }

    bot.hears(allLabels('menu.expressSubmit'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor || !(await isMainManager(actor)) || !(await branchHasExpress(actor.branchId))) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const open = expressSubmitMonth(nowInSeoul());
        if (!open) {
            await ctx.reply(t(ctx.lang, 'xsub.closed', { day: SUBMIT_LAST_DAY }));
            return;
        }
        const { year, month } = open;
        const monthText = `${monthNames(ctx.lang)[month - 1]} ${year}`;
        const branchId = actor.branchId!;
        const orders = await expressService.getReceivedForBranchInMonth(branchId, year, month);
        if (orders.length === 0) {
            await ctx.reply(t(ctx.lang, 'xsub.nothing', { month: monthText }));
            return;
        }
        const branch = await branchService.getBranchById(branchId);
        const suppliers = await branchService.getBranchesByIds([...new Set(orders.map(o => o.supplierBranchId.toString()))].map(id => new Types.ObjectId(id)));
        const file = await buildExpressSubmitFile({
            branch: branch?.name ?? '', branchId: branchId.toString(), year, month, orders,
            supplierNames: new Map(suppliers.map(s => [s._id.toString(), s.name])),
        });
        ctx.session.expressSubmit = { branchId: branchId.toString(), year, month };

        const previous = await submissionService.get(branchId, year, month);
        let caption = t(ctx.lang, 'xsub.caption', { month: monthText, day: SUBMIT_LAST_DAY });
        if (previous?.submittedAt) caption = `${t(ctx.lang, 'xsub.alreadyNote')}\n\n${caption}`;
        const keyboard = new InlineKeyboard().text(t(ctx.lang, 'xsub.btnAsIs'), 'xsub_asis').text(t(ctx.lang, 'common.cancel'), 'xsub_x');
        await ctx.replyWithDocument(new InputFile(file, `Express_${(branch?.name ?? 'branch').replace(/[^\p{L}\p{N}]+/gu, '_')}_${year}-${String(month).padStart(2, '0')}.xlsx`), { caption, reply_markup: keyboard });
    });

    bot.callbackQuery('xsub_x', async (ctx) => {
        ctx.session.expressSubmit = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.editMessageReplyMarkup().catch(() => {});
    });

    // the manager sends the corrected file back
    bot.on('message:document', async (ctx, next) => {
        if (!ctx.session.expressSubmit) return next();
        const checked = await checkState(ctx);
        if (!checked) return;
        const { state, branchId } = checked;

        const doc = ctx.message.document;
        if (!doc.file_name?.toLowerCase().endsWith('.xlsx') || (doc.file_size ?? 0) > MAX_FILE_BYTES) {
            await ctx.reply(t(ctx.lang, 'xsub.sendXlsx'));
            return;
        }
        let buffer: Buffer;
        try {
            const file = await ctx.api.getFile(doc.file_id);
            const res = await fetch(`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${file.file_path}`);
            if (!res.ok) throw new Error(`download failed: ${res.status}`);
            buffer = Buffer.from(await res.arrayBuffer());
        } catch (err) {
            console.error('express submission download failed:', err);
            await ctx.reply(t(ctx.lang, 'xsub.unreadable'));
            return;
        }

        const parsed = await readExpressSubmitFile(buffer, submitMeta(state.branchId, state.year, state.month));
        if ('error' in parsed) {
            await ctx.reply(t(ctx.lang, parsed.error === 'wrongFile' ? 'xsub.wrongFile' : 'xsub.unreadable'));
            return;
        }
        const orders = await expressService.getReceivedForBranchInMonth(branchId, state.year, state.month);
        const result = buildReceivedChanges(parsed.rows, orders);
        if ('errors' in result) {
            await ctx.reply(t(ctx.lang, 'xsub.errors', { list: listOf(result.errors.map(e => t(ctx.lang, e.key, { row: e.row }))) }));
            return;
        }
        state.changes = result.changes;
        const keyboard = new InlineKeyboard().text(t(ctx.lang, 'xsub.btnSubmit'), 'xsub_ok').text(t(ctx.lang, 'common.cancel'), 'xsub_x');
        const text = result.changes.length === 0
            ? t(ctx.lang, 'xsub.noChanges')
            : t(ctx.lang, 'xsub.summary', { n: result.changes.length, list: listOf(result.changes.map(changeLine)) });
        await ctx.reply(text, { reply_markup: keyboard });
    });

    bot.callbackQuery('xsub_asis', async (ctx) => {
        const checked = await checkState(ctx);
        if (!checked) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xsub.expired'), show_alert: true });
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await finalize(ctx, checked.actor, checked.branchId, []);
    });

    bot.callbackQuery('xsub_ok', async (ctx) => {
        const checked = await checkState(ctx);
        if (!checked || !checked.state.changes) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xsub.expired'), show_alert: true });
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await finalize(ctx, checked.actor, checked.branchId, checked.state.changes);
    });

    // apply the corrections to the orders, then record the submission
    async function finalize(ctx: MyContext, actor: Member, branchId: Types.ObjectId, changes: QtyChange[]) {
        const { year, month } = ctx.session.expressSubmit!;
        ctx.session.expressSubmit = undefined;   // a second tap submits nothing

        const orders = await expressService.getReceivedForBranchInMonth(branchId, year, month);
        const byOrder = new Map<string, QtyChange[]>();
        for (const c of changes) byOrder.set(c.orderId, [...(byOrder.get(c.orderId) ?? []), c]);
        for (const [orderId, list] of byOrder) {
            const order = orders.find(o => o._id.toString() === orderId);
            if (!order) continue;
            const wanted = new Map(list.map(c => [c.productId, c.to]));
            const quantities = withQty(order.items, order.receivedItems)
                .map(i => ({ productId: i.productId, qty: wanted.get(i.productId.toString()) ?? i.qty }));
            await expressService.correctReceived(order._id, branchId, quantities, actor._id);
        }
        await submissionService.submit(branchId, year, month, actor._id, nowInSeoul(), changes.map(changeLine));
        await ctx.reply(t(ctx.lang, 'xsub.done', { month: `${monthNames(ctx.lang)[month - 1]} ${year}`, n: changes.length }));
    }
}

// From the 7th to the 10th, once a day from 10:00 Seoul time, the main manager of every branch that received Express
// products last month and has not submitted that month (or got new deliveries after submitting) is reminded.
export function startExpressSubmitReminders(bot: Bot<MyContext>) {
    async function run() {
        try {
            const now = nowInSeoul();
            if (!isReminderDay(now) || now.getUTCHours() < REMIND_FROM_HOUR) return;
            const { year, month } = previousMonthOf(now);
            const daysLeft = SUBMIT_LAST_DAY - now.getUTCDate();
            for (const branchId of await expressService.getBranchIdsReceivedInMonth(year, month)) {
                if (await branchIsRemovedGuest(branchId)) continue;
                const submission = await submissionService.get(branchId, year, month);
                const orders = await expressService.getReceivedForBranchInMonth(branchId, year, month);
                if (submissionIsCurrent(submission?.submittedAt, orders)) continue;
                const managers = await mainManagersOf(branchId);
                if (managers.length === 0) continue;
                if (!(await submissionService.claimReminder(branchId, year, month, dayKey(now)))) continue;
                for (const m of managers) {
                    const lang = m.language ?? DEFAULT_LANG;
                    const text = t(lang, daysLeft > 0 ? 'xsub.remind' : 'xsub.remindLast', {
                        month: `${monthNames(lang)[month - 1]} ${year}`, button: t(lang, 'menu.expressSubmit'), day: SUBMIT_LAST_DAY, n: daysLeft,
                    });
                    await bot.api.sendMessage(m.telegramId, text)
                        .catch((err) => console.error(`express submission reminder to ${m.telegramId} failed: ${err.description ?? err.message}`));
                }
            }
        } catch (err) {
            console.error('express submission reminder run failed:', err);
        }
    }
    run();
    setInterval(run, REMIND_CHECK_MS).unref();
}
