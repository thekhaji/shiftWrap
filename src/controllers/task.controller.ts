import { Api, Bot, InlineKeyboard } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import TaskService from '../models/Task.service';
import MemberService from '../models/Member.service';
import AttendanceService from '../models/Attendance.service';
import { Member } from '../libs/types/member';
import { Attendance } from '../libs/types/attendance';
import { MemberStatus } from '../libs/enums/member.enum';
import { Proof } from '../schema/Advance.model';
import { ExtraTask } from '../schema/Task.model';
import { hasManagerPermission, isManagerOf } from '../libs/utils/permission';
import { branchIsGuest } from '../libs/utils/expressAccess';
import { allLabels, DEFAULT_LANG, Lang, t } from '../libs/i18n';
import { nowInSeoul } from '../libs/utils/time';
import {
    MAX_NOTE, MAX_TASKS, PRIORITY_DAYS_AHEAD, SUMMARY_DELAY_HOURS, addDays, canTickDuring, cleanTitle, dayLabel, shiftDay,
} from '../libs/utils/tasks';
import {
    ChecklistMode, checklistView, shiftSummaryText, taskAssignedDoneView, taskAssignedView,
    taskDeleteView, taskGivePickerView, taskItemView, taskManageView, taskSelfPickerView, taskSelfReportView, taskTodayView, workOf,
    priorityDayView, priorityItemView, priorityManageView, priorityNoticeView, priorityPickView, ShiftSummary,
} from '../views/task.views';

const taskService = new TaskService();
const memberService = new MemberService();
const attendanceService = new AttendanceService();

type Shift = Attendance & { _id: Types.ObjectId };

const langOf = (m: Member): Lang => m.language ?? DEFAULT_LANG;
const HOUR = 60 * 60 * 1000;

// ---------- helpers ----------

// the shift the member can tick tasks for right now (open, or ended a short while ago), with the day it counts for
async function workingShift(member: Member): Promise<{ shift: Shift; day: Date } | null> {
    const shift = await attendanceService.getLatestShift(member._id);
    if (!shift || !canTickDuring(shift, nowInSeoul())) return null;
    return { shift, day: shiftDay(shift.checkIn) };
}

const todaySeoul = () => shiftDay(nowInSeoul());

// the main manager and the assistants of a branch, minus whoever is acting
async function managersOf(branchId: Types.ObjectId, except?: Types.ObjectId): Promise<Member[]> {
    return (await memberService.getManagersByBranch(branchId))
        .filter(m => m.status === MemberStatus.ACTIVE && !(except && m._id.equals(except)));
}

// the main manager or an assistant of a branch (a guest restaurant has no checklist)
async function canManage(m: Member | null): Promise<boolean> {
    return !!m && hasManagerPermission(m) && !(await branchIsGuest(m.branchId));
}

async function namesOf(ids: (Types.ObjectId | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is Types.ObjectId => !!x).map(String))].map(x => new Types.ObjectId(x));
    return new Map((await memberService.getMembersByIds(unique)).map(m => [m._id.toString(), m.name]));
}

function proofFrom(ctx: MyContext): Proof | null {
    const msg = ctx.message;
    if (!msg) return null;
    const at = nowInSeoul();
    const caption = msg.caption?.trim().slice(0, MAX_NOTE) || undefined;
    if (msg.photo?.length) return { kind: 'PHOTO', fileId: msg.photo[msg.photo.length - 1].file_id, text: caption, at };
    if (msg.document) return { kind: 'DOCUMENT', fileId: msg.document.file_id, text: caption, at };
    const text = msg.text?.trim();
    if (text && text.length <= MAX_NOTE) return { kind: 'TEXT', text, at };
    return null;
}

// a message to someone else, with the photo or comment attached; a blocked bot must not break the flow
async function sendTo(api: Api, member: Member, text: string, proof?: Proof, reply_markup?: InlineKeyboard) {
    const chat = member.telegramId;
    const note = proof?.text ? `\n\n${t(langOf(member), 'tk.comment', { text: proof.text })}` : '';
    const full = `${text}${note}`;
    try {
        if (proof?.kind === 'PHOTO' && full.length <= 1024) await api.sendPhoto(chat, proof.fileId!, { caption: full, reply_markup });
        else if (proof?.kind === 'DOCUMENT' && full.length <= 1024) await api.sendDocument(chat, proof.fileId!, { caption: full, reply_markup });
        else {
            if (proof?.kind === 'PHOTO') await api.sendPhoto(chat, proof.fileId!);
            if (proof?.kind === 'DOCUMENT') await api.sendDocument(chat, proof.fileId!);
            await api.sendMessage(chat, full.slice(0, 4000), { reply_markup });
        }
    } catch (err: any) {
        console.error(`task notice to ${chat} failed: ${err.description ?? err.message}`);
    }
}

// everything the checklist message shows for one person on one branch
async function checklistFor(member: Member, branchId: Types.ObjectId, working: { shift: Shift; day: Date } | null) {
    const day = working?.day ?? todaySeoul();
    const [priority, tasks, doneList, assigned] = await Promise.all([
        taskService.priorityForDay(branchId, day),
        taskService.listTasks(branchId),
        taskService.doneOn(branchId, day),
        taskService.openAssignedFor(member._id),
    ]);
    const last = await taskService.lastDone(tasks.map(x => x._id));
    const done = new Map(doneList.map(d => [d.taskId.toString(), d]));
    const names = await namesOf([
        ...doneList.map(d => d.memberId), ...[...last.values()].map(d => d.memberId), ...assigned.map(a => a.assignedBy),
        ...priority.flatMap(p => [p.createdBy, p.doneBy]),
    ]);
    return {
        priority, tasks, done, last, names, assigned, day,
        canTick: !!working && working.shift.branchId.equals(branchId),
        shiftId: working?.shift._id.toString(),
    };
}

// ---------- check-in and check-out ----------

// called by the attendance controller right after a check-in or check-out at a branch
export async function showShiftTasks(ctx: MyContext, shift: Shift, mode: 'in' | 'out') {
    const member = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id).catch(() => null) : null;
    if (member) await sendShiftTasks(ctx.api, member, shift, mode);
}

// the same, sent to the person's chat: also after a check-in or check-out on the branch tablet
export async function sendShiftTasks(api: Api, member: Member, shift: Shift, mode: 'in' | 'out') {
    try {
        const data = await checklistFor(member, shift.branchId, { shift, day: shiftDay(shift.checkIn) });
        if (mode === 'out' && data.tasks.length === 0 && data.priority.length === 0) return;   // nothing to tick, nothing to summarise
        // check-in: only when something has to be done today (asked by a manager for the team, or given to this person)
        if (mode === 'in' && data.priority.length === 0 && data.assigned.length === 0) return;
        const view = checklistView(langOf(member), mode, data);
        await api.sendMessage(member.telegramId, view.text, { reply_markup: view.keyboard });
    } catch (err) {
        console.error('shift tasks failed:', err);   // the check-in itself already succeeded
    }
}

// what the managers get when someone's shift ends: the priority tasks and checklist tasks they did, and what is
// still open for that day. null when the branch has neither a checklist nor priority tasks for the day.
async function shiftSummaryOf(shift: Shift): Promise<{ member: Member; summary: ShiftSummary } | null> {
    const day = shiftDay(shift.checkIn);
    const [tasks, priority] = await Promise.all([taskService.listTasks(shift.branchId), taskService.priorityForDay(shift.branchId, day)]);
    if (tasks.length === 0 && priority.length === 0) return null;
    const member = await memberService.getMemberById(shift.memberId);
    if (!member) return null;
    const [mine, prioMine] = await Promise.all([taskService.doneInShift(shift._id), taskService.priorityDoneInShift(shift._id)]);
    const title = new Map(tasks.map(x => [x._id.toString(), x.title]));
    // a checklist task the manager picked counts once, under the ⭐ ones
    const pickedDone = new Set(prioMine.filter(p => p.taskId).map(p => p.taskId!.toString()));
    return {
        member,
        summary: {
            name: member.name,
            from: shift.checkIn,
            to: shift.checkOut ?? nowInSeoul(),
            prioDone: prioMine.map(p => p.title),
            prioLeft: priority.filter(p => p.status === 'OPEN').map(p => p.title),
            ticked: mine.filter(d => !pickedDone.has(d.taskId.toString())).map(d => title.get(d.taskId.toString())).filter((x): x is string => !!x),
        },
    };
}

async function sendShiftSummary(api: Api, shift: Shift) {
    const built = await shiftSummaryOf(shift);
    if (!built) return;
    for (const m of await managersOf(shift.branchId, built.member._id)) {
        await sendTo(api, m, shiftSummaryText(langOf(m), built.summary));
    }
}

const SUMMARY_CHECK_MS = 15 * 60 * 1000;
const SUMMARY_WINDOW_HOURS = 6;

// A check-out whose "That's all" was never tapped still reaches the managers, an hour later.
export function startTaskSummaries(bot: Bot<MyContext>) {
    async function run() {
        try {
            const now = nowInSeoul().getTime();
            const shifts = await attendanceService.getShiftsWithoutTaskSummary(
                new Date(now - SUMMARY_WINDOW_HOURS * HOUR), new Date(now - SUMMARY_DELAY_HOURS * HOUR));
            for (const shift of shifts) {
                if (!(await shiftSummaryOf(shift))) continue;   // nothing to report for this branch
                if (!(await attendanceService.claimTaskSummary(shift._id))) continue;
                await sendShiftSummary(bot.api, shift);
            }
        } catch (err) {
            console.error('task summary run failed:', err);
        }
    }
    run();
    setInterval(run, SUMMARY_CHECK_MS).unref();
}

// ---------- the controller ----------

export function taskController(bot: Bot<MyContext>) {

    async function actorOf(ctx: MyContext): Promise<Member | null> {
        return ctx.from ? memberService.getMemberByTelegramId(ctx.from.id) : null;
    }

    async function expired(ctx: MyContext) {
        ctx.session.tasks = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.expired'), show_alert: true });
    }

    // ===== everyone who works: 📋 Tasks =====

    bot.hears(allLabels('menu.tasks'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return;
        const working = await workingShift(actor);
        const branchId = working?.shift.branchId ?? actor.branchId;
        if (!branchId) {
            await ctx.reply(t(ctx.lang, 'tk.noBranch'));
            return;
        }
        const view = checklistView(ctx.lang, 'menu', await checklistFor(actor, branchId, working));
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    // tick a checklist task: anyone working at that branch that day; the first tick counts
    bot.callbackQuery(/^tk_t:/, async (ctx) => {
        const [, id, m] = ctx.callbackQuery.data.split(':');
        const mode: ChecklistMode = m === 'o' ? 'out' : m === 'i' ? 'in' : 'menu';
        const actor = await actorOf(ctx);
        const task = await taskService.getTask(id);
        if (!actor || !task) return expired(ctx);
        const working = await workingShift(actor);
        if (!working || !working.shift.branchId.equals(task.branchId)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.notWorking'), show_alert: true });
            return;
        }
        const done = await taskService.tick(task, actor._id, working.shift._id, working.day);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, done ? 'tk.ticked' : 'tk.alreadyTicked', { title: task.title }) });
        const view = checklistView(ctx.lang, mode, await checklistFor(actor, task.branchId, working));
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // "That's all" at check-out: the managers get the summary now
    bot.callbackQuery(/^tk_end:/, async (ctx) => {
        const id = ctx.callbackQuery.data.split(':')[1];
        const actor = await actorOf(ctx);
        const shift = actor ? await attendanceService.getLatestShift(actor._id) : null;
        if (!actor || !shift || shift._id.toString() !== id) return expired(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        if (await attendanceService.claimTaskSummary(shift._id)) await sendShiftSummary(ctx.api, shift);
        await ctx.reply(t(ctx.lang, 'tk.endThanks'));
    });

    // a task a manager gave: "Done" asks for a photo or comment first
    bot.callbackQuery(/^tk_d:/, async (ctx) => {
        const id = ctx.callbackQuery.data.split(':')[1];
        const actor = await actorOf(ctx);
        const task = await taskService.getExtra(id);
        if (!actor || !task || task.kind !== 'ASSIGNED' || !task.memberId.equals(actor._id)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        if (task.status !== 'OPEN') {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.alreadyReported'), show_alert: true });
            return;
        }
        ctx.session.tasks = { step: 'doneProof', extraId: id };
        await ctx.answerCallbackQuery();
        const keyboard = new InlineKeyboard().text(t(ctx.lang, 'tk.btnSkip'), `tk_ds:${id}`).row().text(t(ctx.lang, 'common.cancel'), 'tk_x');
        await ctx.reply(t(ctx.lang, 'tk.askDoneProof', { title: task.title ?? '' }), { reply_markup: keyboard });
    });

    async function finishAssigned(ctx: MyContext, actor: Member, id: string, proof?: Proof) {
        ctx.session.tasks = undefined;
        const task = await taskService.completeAssigned(id, actor._id, proof);
        if (!task) {
            await ctx.reply(t(ctx.lang, 'tk.alreadyReported'));
            return;
        }
        await ctx.reply(t(ctx.lang, 'tk.assignedThanks'));
        // whoever gave it, and the other managers of the branch
        const managers = await managersOf(task.branchId, actor._id);
        const giver = task.assignedBy && !task.assignedBy.equals(actor._id) && !managers.some(m => m._id.equals(task.assignedBy!))
            ? await memberService.getMemberById(task.assignedBy) : null;
        for (const m of giver ? [...managers, giver] : managers) {
            const view = taskAssignedDoneView(langOf(m), task, actor.name);
            await sendTo(ctx.api, m, view.text, task.proof, view.keyboard);
        }
    }

    bot.callbackQuery(/^tk_ds:/, async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return expired(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await finishAssigned(ctx, actor, ctx.callbackQuery.data.split(':')[1]);
    });

    // something done without being asked
    bot.callbackQuery('tk_self', async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return expired(ctx);
        const working = await workingShift(actor);
        const branchId = working?.shift.branchId ?? actor.branchId;
        if (!branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.noBranch'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
        // working here today: the checklist tasks still open can be picked; otherwise they write what they did
        const open = working && working.shift.branchId.equals(branchId)
            ? await openTasksFor(branchId, working.day)
            : [];
        if (open.length === 0) return askSelfText(ctx, branchId);
        ctx.session.tasks = undefined;
        const view = taskSelfPickerView(ctx.lang, open);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    async function openTasksFor(branchId: Types.ObjectId, day: Date) {
        const [tasks, done] = await Promise.all([taskService.listTasks(branchId), taskService.doneOn(branchId, day)]);
        const doneIds = new Set(done.map(d => d.taskId.toString()));
        return tasks.filter(x => !doneIds.has(x._id.toString()));
    }

    async function askSelfText(ctx: MyContext, branchId: Types.ObjectId) {
        ctx.session.tasks = { step: 'selfProof', branchId: branchId.toString() };
        await ctx.reply(t(ctx.lang, 'tk.askSelf'), { reply_markup: new InlineKeyboard().text(t(ctx.lang, 'common.cancel'), 'tk_x') });
    }

    // "Something else": write it, or send a photo with a caption
    bot.callbackQuery(/^tk_so/, async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor) return expired(ctx);
        const working = await workingShift(actor);
        const branchId = working?.shift.branchId ?? actor.branchId;
        if (!branchId) return expired(ctx);
        await ctx.answerCallbackQuery();
        // the check-out list keeps its buttons (and its «That's all»); the picker is done with
        if (ctx.callbackQuery.data === 'tk_so') await ctx.editMessageReplyMarkup().catch(() => {});
        await askSelfText(ctx, branchId);
    });

    // a checklist task done on their own: it is ticked now, then a photo or comment can go with it
    bot.callbackQuery(/^tk_sp:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const task = await taskService.getTask(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !task) return expired(ctx);
        const working = await workingShift(actor);
        if (!working || !working.shift.branchId.equals(task.branchId)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.notWorking'), show_alert: true });
            return;
        }
        const done = await taskService.tick(task, actor._id, working.shift._id, working.day);
        if (!done) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.alreadyTicked', { title: task.title }), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        ctx.session.tasks = { step: 'selfProof', branchId: task.branchId.toString(), title: task.title };
        const keyboard = new InlineKeyboard().text(t(ctx.lang, 'tk.btnSkip'), 'tk_ss');
        await ctx.reply(t(ctx.lang, 'tk.askSelfTaskProof', { title: task.title }), { reply_markup: keyboard });
    });

    // no photo or comment: the managers hear about the checklist task alone
    bot.callbackQuery('tk_ss', async (ctx) => {
        const actor = await actorOf(ctx);
        const s = ctx.session.tasks;
        if (!actor || s?.step !== 'selfProof' || !s.branchId || !s.title) return expired(ctx);
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup().catch(() => {});
        await finishSelf(ctx, actor, new Types.ObjectId(s.branchId), undefined, s.title);
    });

    async function finishSelf(ctx: MyContext, actor: Member, branchId: Types.ObjectId, proof?: Proof, title?: string) {
        ctx.session.tasks = undefined;
        const task: ExtraTask = await taskService.reportSelf(branchId, actor._id, proof, title);
        await ctx.reply(t(ctx.lang, 'tk.selfThanks'));
        for (const m of await managersOf(task.branchId, actor._id)) {
            const view = taskSelfReportView(langOf(m), task, actor.name);
            await sendTo(ctx.api, m, view.text, proof, view.keyboard);
        }
    }

    // a manager's 👍: the first one counts and the person hears about it
    bot.callbackQuery(/^tk_ty:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const task = await taskService.getExtra(ctx.callbackQuery.data.split(':')[1]);
        if (!actor || !task || !isManagerOf(actor, task.branchId.toString())) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const thanked = await taskService.thank(task._id.toString(), task.branchId, actor._id);
        await ctx.editMessageReplyMarkup().catch(() => {});
        if (!thanked) {
            const by = task.thankedBy ? await memberService.getMemberById(task.thankedBy) : null;
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.alreadyThanked', { name: by?.name ?? '—' }), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.thankSent') });
        const employee = await memberService.getMemberById(task.memberId);
        if (employee) {
            const what = workOf(langOf(employee), task);
            await sendTo(ctx.api, employee, t(langOf(employee), 'tk.thanked', { name: actor.name, what }));
        }
    });

    bot.callbackQuery('tk_x', async (ctx) => {
        ctx.session.tasks = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.deleteMessage().catch(() => {});
    });

    // ===== the main manager and assistants: 📋 Branch checklist =====

    async function manager(ctx: MyContext): Promise<(Member & { branchId: Types.ObjectId }) | null> {
        const actor = await actorOf(ctx);
        return actor && actor.branchId && await canManage(actor) ? actor as Member & { branchId: Types.ObjectId } : null;
    }

    async function showManage(ctx: MyContext, branchId: Types.ObjectId, edit: boolean) {
        const view = taskManageView(ctx.lang, await taskService.listTasks(branchId));
        if (edit) await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
        else await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    async function showItem(ctx: MyContext, id: string, branchId: Types.ObjectId) {
        const task = await taskService.getTask(id);
        if (!task || !task.branchId.equals(branchId)) return expired(ctx);
        await ctx.answerCallbackQuery();
        const last = (await taskService.lastDone([task._id])).get(id);
        const view = taskItemView(ctx.lang, task, last, await namesOf([last?.memberId]));
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.hears(allLabels('menu.taskManage'), async (ctx) => {
        const m = await manager(ctx);
        if (!m) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        await showManage(ctx, m.branchId, false);
    });

    bot.callbackQuery('tk_m', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        ctx.session.tasks = undefined;
        await ctx.answerCallbackQuery();
        await showManage(ctx, m.branchId, true);
    });

    bot.callbackQuery('tk_add', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        if (await taskService.countTasks(m.branchId) >= MAX_TASKS) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.tooMany', { max: MAX_TASKS }), show_alert: true });
            return;
        }
        ctx.session.tasks = { step: 'title' };
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'tk.askTitle'), { reply_markup: new InlineKeyboard().text(t(ctx.lang, 'tk.btnBack'), 'tk_m') }).catch(() => {});
    });

    bot.callbackQuery(/^tk_i:/, async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        await showItem(ctx, ctx.callbackQuery.data.split(':')[1], m.branchId);
    });

    bot.callbackQuery(/^tk_del:/, async (ctx) => {
        const m = await manager(ctx);
        const task = m ? await taskService.getTask(ctx.callbackQuery.data.split(':')[1]) : null;
        if (!m || !task || !task.branchId.equals(m.branchId)) return expired(ctx);
        await ctx.answerCallbackQuery();
        const view = taskDeleteView(ctx.lang, task);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^tk_dy:/, async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        const removed = await taskService.removeTask(ctx.callbackQuery.data.split(':')[1], m.branchId);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, removed ? 'tk.deleted' : 'tk.expired') });
        await showManage(ctx, m.branchId, true);
    });

    // give one person a task
    bot.callbackQuery('tk_give', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        const members = (await memberService.getActiveMembersByBranch(m.branchId)).filter(x => !x._id.equals(m._id));
        if (members.length === 0) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.noPeople'), show_alert: true });
            return;
        }
        const onShift = new Set((await attendanceService.getOpenMemberIds(m.branchId)).map(String));
        await ctx.answerCallbackQuery();
        const view = taskGivePickerView(ctx.lang, members, onShift);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^tk_g:/, async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        const memberId = ctx.callbackQuery.data.split(':')[1];
        // a member id from a button is client-controlled: it must be someone in the manager's branch
        const member = (await memberService.getActiveMembersByBranch(m.branchId)).find(x => x._id.toString() === memberId);
        if (!member) return expired(ctx);
        ctx.session.tasks = { step: 'giveText', memberId };
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'tk.askGiveText', { name: member.name }), { reply_markup: new InlineKeyboard().text(t(ctx.lang, 'tk.btnBack'), 'tk_m') }).catch(() => {});
    });

    // ===== priority tasks =====

    // tick one: anyone working at that branch on (or after) its day; the first tick counts
    bot.callbackQuery(/^tk_pt:/, async (ctx) => {
        const [, id, m] = ctx.callbackQuery.data.split(':');
        const mode: ChecklistMode = m === 'o' ? 'out' : m === 'i' ? 'in' : 'menu';
        const actor = await actorOf(ctx);
        const p = await taskService.getPriority(id);
        if (!actor || !p) return expired(ctx);
        const working = await workingShift(actor);
        if (!working || !working.shift.branchId.equals(p.branchId)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.notWorking'), show_alert: true });
            return;
        }
        if (p.status === 'OPEN' && new Date(p.day).getTime() > working.day.getTime()) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.prioNotYet', { date: dayLabel(p.day) }), show_alert: true });
            return;
        }
        const done = await taskService.tickPriority(id, p.branchId, actor._id, working.shift._id, working.day);
        // picked from the checklist: the checklist task counts as done that day too (and its "last done" moves)
        const fromList = done?.taskId ? await taskService.getTask(done.taskId.toString()) : null;
        if (fromList) await taskService.tick(fromList, actor._id, working.shift._id, working.day);
        await ctx.answerCallbackQuery({
            text: done ? t(ctx.lang, 'tk.ticked', { title: p.title }) : t(ctx.lang, p.status === 'REMOVED' ? 'tk.prioRemovedShort' : 'tk.alreadyTicked', { title: p.title }),
        });
        const view = checklistView(ctx.lang, mode, await checklistFor(actor, p.branchId, working));
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    async function showPriority(ctx: MyContext, branchId: Types.ObjectId, edit: boolean) {
        const today = todaySeoul();
        const [forToday, upcoming] = await Promise.all([taskService.priorityForDay(branchId, today), taskService.upcomingPriority(branchId, today)]);
        const view = priorityManageView(ctx.lang, today, forToday.filter(p => p.status === 'OPEN'), upcoming);
        if (edit) await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
        else await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    bot.callbackQuery('tk_p', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        ctx.session.tasks = undefined;
        await ctx.answerCallbackQuery();
        await showPriority(ctx, m.branchId, true);
    });

    // what to ask for today (or another day): checklist tasks, or something written by hand
    async function showPick(ctx: MyContext, branchId: Types.ObjectId, picks: string[]) {
        const view = priorityPickView(ctx.lang, await taskService.listTasks(branchId), picks);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.callbackQuery('tk_pa', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        await ctx.answerCallbackQuery();
        if (await taskService.countTasks(m.branchId) === 0) {
            // no checklist yet: straight to writing it
            ctx.session.tasks = { step: 'prioTitle' };
            await ctx.editMessageText(t(ctx.lang, 'tk.askPrioTitle'), { reply_markup: new InlineKeyboard().text(t(ctx.lang, 'tk.btnBack'), 'tk_p') }).catch(() => {});
            return;
        }
        ctx.session.tasks = { step: 'prioPick', picks: [] };
        await showPick(ctx, m.branchId, []);
    });

    bot.callbackQuery(/^tk_ps:/, async (ctx) => {
        const m = await manager(ctx);
        const s = ctx.session.tasks;
        const id = ctx.callbackQuery.data.split(':')[1];
        const task = m ? await taskService.getTask(id) : null;
        if (!m || s?.step !== 'prioPick' || !task || !task.branchId.equals(m.branchId)) return expired(ctx);
        const picks = s.picks ?? [];
        s.picks = picks.includes(id) ? picks.filter(x => x !== id) : [...picks, id];
        await ctx.answerCallbackQuery();
        await showPick(ctx, m.branchId, s.picks);
    });

    bot.callbackQuery('tk_pw', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        ctx.session.tasks = { step: 'prioTitle' };
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'tk.askPrioTitle'), { reply_markup: new InlineKeyboard().text(t(ctx.lang, 'tk.btnBack'), 'tk_pa') }).catch(() => {});
    });

    bot.callbackQuery('tk_pn', async (ctx) => {
        const m = await manager(ctx);
        const s = ctx.session.tasks;
        if (!m || s?.step !== 'prioPick' || !s.picks?.length) return expired(ctx);
        const tasks = (await taskService.listTasks(m.branchId)).filter(x => s.picks!.includes(x._id.toString()));
        if (tasks.length === 0) return expired(ctx);
        ctx.session.tasks = { step: 'prioDay', picks: tasks.map(x => x._id.toString()) };
        await ctx.answerCallbackQuery();
        const view = priorityDayView(ctx.lang, tasks.map(x => x.title).join('», «'), todaySeoul());
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // the day picked: saved, and whoever is at work now hears about tasks for today
    bot.callbackQuery(/^tk_pd:/, async (ctx) => {
        const m = await manager(ctx);
        const s = ctx.session.tasks;
        if (!m || s?.step !== 'prioDay' || (!s.title && !s.picks?.length)) return expired(ctx);
        const today = todaySeoul();
        const day = new Date(`${ctx.callbackQuery.data.slice('tk_pd:'.length)}T00:00:00Z`);
        if (isNaN(day.getTime()) || day < today || day > addDays(today, PRIORITY_DAYS_AHEAD)) return expired(ctx);
        ctx.session.tasks = undefined;   // a second tap adds nothing
        const added = [];
        if (s.title) {
            const p = await taskService.addPriority(m.branchId, s.title, day, m._id);
            if (p) added.push(p);
        } else {
            const picked = (await taskService.listTasks(m.branchId)).filter(x => s.picks!.includes(x._id.toString()));
            for (const x of picked) {
                const p = await taskService.addPriority(m.branchId, x.title, day, m._id, x._id);
                if (p) added.push(p);
            }
        }
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'tk.prioAdded', { date: dayLabel(day) }) });
        if (added.length > 0 && day.getTime() === today.getTime()) {
            const atWork = await attendanceService.getOpenMemberIds(m.branchId);
            const people = await memberService.getMembersByIds(atWork.filter(id => !id.equals(m._id)));
            for (const person of people) {
                const view = priorityNoticeView(langOf(person), added, m.name);
                await sendTo(ctx.api, person, view.text, undefined, view.keyboard);
            }
        }
        await showPriority(ctx, m.branchId, true);
    });

    bot.callbackQuery(/^tk_pi:/, async (ctx) => {
        const m = await manager(ctx);
        const p = m ? await taskService.getPriority(ctx.callbackQuery.data.split(':')[1]) : null;
        if (!m || !p || !p.branchId.equals(m.branchId) || p.status !== 'OPEN') return expired(ctx);
        await ctx.answerCallbackQuery();
        const by = await memberService.getMemberById(p.createdBy);
        const view = priorityItemView(ctx.lang, p, by?.name ?? '—');
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^tk_pr:/, async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        const removed = await taskService.removePriority(ctx.callbackQuery.data.split(':')[1], m.branchId);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, removed ? 'tk.prioRemoved' : 'tk.expired') });
        await showPriority(ctx, m.branchId, true);
    });

    // what the branch did today
    bot.callbackQuery('tk_today', async (ctx) => {
        const m = await manager(ctx);
        if (!m) return expired(ctx);
        const day = todaySeoul();
        const [priority, tasks, doneList, open, extras] = await Promise.all([
            taskService.priorityForDay(m.branchId, day),
            taskService.listTasks(m.branchId),
            taskService.doneOn(m.branchId, day),
            taskService.openAssignedInBranch(m.branchId),
            taskService.doneExtrasSince(m.branchId, day),
        ]);
        const names = await namesOf([...doneList.map(d => d.memberId), ...open.map(x => x.memberId), ...extras.map(x => x.memberId), ...priority.map(p => p.doneBy)]);
        await ctx.answerCallbackQuery();
        const view = taskTodayView(ctx.lang, { day, priority, tasks, done: new Map(doneList.map(d => [d.taskId.toString(), d])), open, extras, names });
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // ===== typed answers, photos and comments =====

    bot.on(['message:text', 'message:photo', 'message:document'], async (ctx, next) => {
        const s = ctx.session.tasks;
        if (!s || s.step === 'prioDay' || s.step === 'prioPick') return next();
        const actor = await actorOf(ctx);
        if (!actor) {
            ctx.session.tasks = undefined;
            return next();
        }

        if (s.step === 'prioTitle') {
            if (!(await canManage(actor)) || !actor.branchId) {
                ctx.session.tasks = undefined;
                return next();
            }
            const title = cleanTitle(ctx.message.text);
            if (!title) {
                await ctx.reply(t(ctx.lang, 'tk.badTitle'));
                return;
            }
            ctx.session.tasks = { step: 'prioDay', title };
            const view = priorityDayView(ctx.lang, title, todaySeoul());
            await ctx.reply(view.text, { reply_markup: view.keyboard });
            return;
        }

        if (s.step === 'title' || s.step === 'giveText') {
            const m = await canManage(actor) && actor.branchId ? actor : null;
            if (!m) {
                ctx.session.tasks = undefined;
                return next();
            }
            const text = s.step === 'title' ? cleanTitle(ctx.message.text) : ctx.message.text?.trim().slice(0, MAX_NOTE + 1);
            if (!text || text.length > MAX_NOTE) {
                await ctx.reply(t(ctx.lang, s.step === 'title' ? 'tk.badTitle' : 'tk.badText', { max: MAX_NOTE }));
                return;
            }
            if (s.step === 'title') {
                ctx.session.tasks = undefined;
                if (await taskService.countTasks(m.branchId!) >= MAX_TASKS) {
                    await ctx.reply(t(ctx.lang, 'tk.tooMany', { max: MAX_TASKS }));
                    return;
                }
                await taskService.addTask(m.branchId!, text, m._id);
                await ctx.reply(t(ctx.lang, 'tk.added'));
                await showManage(ctx, m.branchId!, false);
                return;
            }
            ctx.session.tasks = undefined;
            const member = (await memberService.getActiveMembersByBranch(m.branchId!)).find(x => x._id.toString() === s.memberId);
            if (!member) {
                await ctx.reply(t(ctx.lang, 'tk.expired'));
                return;
            }
            const task = await taskService.assign(m.branchId!, member._id, text, m._id);
            const view = taskAssignedView(langOf(member), task, m.name);
            await sendTo(ctx.api, member, view.text, undefined, view.keyboard);
            await ctx.reply(t(ctx.lang, 'tk.given', { name: member.name }));
            return;
        }

        // doneProof / selfProof: a photo (with or without a caption), a file, or words
        const proof = proofFrom(ctx);
        if (!proof) {
            await ctx.reply(t(ctx.lang, 'tk.badText', { max: MAX_NOTE }));
            return;
        }
        if (s.step === 'doneProof' && s.extraId) {
            await finishAssigned(ctx, actor, s.extraId, proof);
            return;
        }
        if (s.step === 'selfProof' && s.branchId) {
            await finishSelf(ctx, actor, new Types.ObjectId(s.branchId), proof, s.title);
            return;
        }
        ctx.session.tasks = undefined;
        return next();
    });
}
