import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';
import { Member } from '../libs/types/member';
import { BranchTask, ExtraTask, PriorityTask, TaskDone } from '../schema/Task.model';
import { MAX_TASKS, PRIORITY_DAYS_AHEAD, addDays, clockOf, dayLabel, shortLabel } from '../libs/utils/tasks';

export type ChecklistMode = 'in' | 'out' | 'menu';   // shown at check-in, at check-out, or from the 📋 Tasks button

export interface ChecklistData {
    priority: PriorityTask[];          // asked by a manager for this day (or overdue), open or done that day
    tasks: BranchTask[];
    done: Map<string, TaskDone>;       // ticks of the shift's day, by task id
    last: Map<string, TaskDone>;       // latest tick of each task, for "when needed" tasks
    names: Map<string, string>;        // member id -> name
    assigned: ExtraTask[];             // tasks a manager gave this person, still open
    canTick: boolean;                  // working at this branch today
    day: Date;
    shiftId?: string;                  // for the check-out "That's all" button
}

const nameOf = (names: Map<string, string>, id?: { toString(): string }) => (id ? names.get(id.toString()) : undefined) ?? '—';

function taskLine(lang: Lang, task: BranchTask, data: ChecklistData): string {
    const done = data.done.get(task._id.toString());
    if (done) return t(lang, 'tk.lineDone', { title: task.title, name: nameOf(data.names, done.memberId), time: clockOf(done.at) });
    const last = data.last.get(task._id.toString());
    if (last) return t(lang, 'tk.lineLast', { title: task.title, date: dayLabel(last.day), name: nameOf(data.names, last.memberId) });
    return t(lang, 'tk.lineOpen', { title: task.title });
}

function priorityLine(lang: Lang, p: PriorityTask, today: Date, names: Map<string, string>): string {
    if (p.status === 'DONE') return t(lang, 'tk.lineDone', { title: p.title, name: nameOf(names, p.doneBy), time: p.doneAt ? clockOf(p.doneAt) : '' });
    const overdue = new Date(p.day).getTime() < new Date(today).getTime();
    return t(lang, overdue ? 'tk.prioLineLate' : 'tk.prioLine', { title: p.title, date: dayLabel(p.day) });
}

// The day's list, in the order the work matters: what the manager asked for today, then the checklist,
// then the tasks given to this person, then work done without being asked. Every open task is a button.
export function checklistView(lang: Lang, mode: ChecklistMode, data: ChecklistData) {
    const lines: string[] = [];
    const head = mode === 'out' ? 'tk.outTitle' : 'tk.dayTitle';
    lines.push(t(lang, head, { date: dayLabel(data.day) }));

    if (data.priority.length > 0) {
        const askers = [...new Set(data.priority.map(p => nameOf(data.names, p.createdBy)))].join(', ');
        lines.push('', t(lang, mode === 'out' ? 'tk.prioHeadOut' : 'tk.prioHead', { name: askers }));
        lines.push(...data.priority.map(p => priorityLine(lang, p, data.day, data.names)));
    }

    // a checklist task the manager picked for today is listed once, with the ⭐ ones
    const picked = new Set(data.priority.filter(p => p.taskId).map(p => p.taskId!.toString()));
    const shown = data.tasks.filter(x => !picked.has(x._id.toString()));
    // at check-in only what the manager asked for; at check-out and in «📋 Tasks» the whole checklist
    const list = mode === 'in' ? [] : shown;
    if (data.tasks.length === 0 && data.priority.length === 0) lines.push('', t(lang, 'tk.noTasks'));
    if (list.length > 0) lines.push('', t(lang, 'tk.listHead'), ...list.map(x => taskLine(lang, x, data)));
    if ((data.tasks.length > 0 || data.priority.length > 0) && !data.canTick) lines.push('', t(lang, 'tk.checkInToTick'));
    if (mode === 'in' && shown.length > 0) lines.push('', t(lang, 'tk.inMore'));
    if (data.assigned.length > 0) {
        lines.push('', t(lang, 'tk.forYouHead'));
        for (const a of data.assigned) lines.push(t(lang, 'tk.forYouLine', { title: a.title ?? '', name: nameOf(data.names, a.assignedBy) }));
    }

    const keyboard = new InlineKeyboard();
    const m = mode === 'out' ? 'o' : mode === 'in' ? 'i' : 'm';
    if (data.canTick) {
        for (const p of data.priority) {
            if (p.status === 'OPEN') keyboard.text(`⭐ ${shortLabel(p.title)}`, `tk_pt:${p._id}:${m}`).row();
        }
        for (const x of list) {
            if (data.done.has(x._id.toString())) continue;
            keyboard.text(`⬜ ${shortLabel(x.title)}`, `tk_t:${x._id}:${m}`).row();
        }
    }
    for (const a of data.assigned) keyboard.text(t(lang, 'tk.btnAssignedDone', { title: shortLabel(a.title ?? '', 30) }), `tk_d:${a._id}`).row();
    // at check-out the checklist is already above: the last choice is straight to "something else"
    if (mode === 'out') keyboard.text(t(lang, 'tk.btnSelfOut'), 'tk_so:o').row();
    else keyboard.text(t(lang, 'tk.btnSelf'), 'tk_self').row();
    if (mode === 'out' && data.shiftId) keyboard.text(t(lang, 'tk.btnEnd'), `tk_end:${data.shiftId}`).row();
    return { text: lines.join('\n'), keyboard };
}

// ---------- the manager's side ----------

export function taskManageView(lang: Lang, tasks: BranchTask[]) {
    const lines = [t(lang, 'tk.mTitle'), '', t(lang, 'tk.mCount', { n: tasks.length })];
    if (tasks.length === 0) lines.push('', t(lang, 'tk.mEmpty'));
    const keyboard = new InlineKeyboard();
    for (const x of tasks) keyboard.text(`📋 ${shortLabel(x.title)}`, `tk_i:${x._id}`).row();
    if (tasks.length < MAX_TASKS) keyboard.text(t(lang, 'tk.btnAdd'), 'tk_add').row();
    keyboard.text(t(lang, 'tk.btnPriority'), 'tk_p').row();
    keyboard.text(t(lang, 'tk.btnGive'), 'tk_give').row();
    keyboard.text(t(lang, 'tk.btnToday'), 'tk_today').row();
    keyboard.text(t(lang, 'tk.btnClose'), 'tk_x');
    return { text: lines.join('\n'), keyboard };
}

export function taskItemView(lang: Lang, task: BranchTask, last: TaskDone | undefined, names: Map<string, string>) {
    const lines = [
        `📋 ${task.title}`,
        last ? t(lang, 'tk.itemLast', { date: dayLabel(last.day), time: clockOf(last.at), name: nameOf(names, last.memberId) }) : t(lang, 'tk.itemNever'),
    ];
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'tk.btnDelete'), `tk_del:${task._id}`).row()
        .text(t(lang, 'tk.btnBack'), 'tk_m');
    return { text: lines.join('\n'), keyboard };
}

export function taskDeleteView(lang: Lang, task: BranchTask) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'tk.btnDeleteYes'), `tk_dy:${task._id}`).row()
        .text(t(lang, 'tk.btnBack'), `tk_i:${task._id}`);
    return { text: t(lang, 'tk.askDelete', { title: task.title }), keyboard };
}

// who to give a task to: everyone in the branch, those checked in now marked 🟢
export function taskGivePickerView(lang: Lang, members: Member[], onShift: Set<string>) {
    const keyboard = new InlineKeyboard();
    const ordered = [...members].sort((a, b) => Number(onShift.has(b._id.toString())) - Number(onShift.has(a._id.toString())) || a.name.localeCompare(b.name));
    for (const m of ordered) keyboard.text(`${onShift.has(m._id.toString()) ? '🟢 ' : ''}${m.name}`, `tk_g:${m._id}`).row();
    keyboard.text(t(lang, 'tk.btnBack'), 'tk_m');
    return { text: t(lang, 'tk.pickPerson'), keyboard };
}

export interface TodayData {
    day: Date;
    priority: PriorityTask[];          // for today or overdue, open or done today
    tasks: BranchTask[];
    done: Map<string, TaskDone>;
    open: ExtraTask[];                 // given tasks not done yet
    extras: ExtraTask[];               // given tasks done today and work reported today
    names: Map<string, string>;
}

// what the branch did today
export function taskTodayView(lang: Lang, d: TodayData) {
    const lines = [t(lang, 'tk.todayTitle', { date: dayLabel(d.day) })];
    // checklist tasks done today that the manager had not picked (those are in the ⭐ part)
    const picked = new Set(d.priority.filter(p => p.taskId).map(p => p.taskId!.toString()));
    const alsoDone = d.tasks.filter(x => d.done.has(x._id.toString()) && !picked.has(x._id.toString()));
    const line = (x: BranchTask) => {
        const done = d.done.get(x._id.toString());
        return done
            ? t(lang, 'tk.lineDone', { title: x.title, name: nameOf(d.names, done.memberId), time: clockOf(done.at) })
            : t(lang, 'tk.lineOpen', { title: x.title });
    };
    if (d.priority.length > 0) {
        const n = d.priority.filter(p => p.status === 'DONE').length;
        lines.push('', t(lang, 'tk.todayPrio', { done: n, total: d.priority.length }), ...d.priority.map(p => priorityLine(lang, p, d.day, d.names)));
    }
    if (alsoDone.length > 0) lines.push('', t(lang, 'tk.todayNeeded'), ...alsoDone.map(line));
    if (d.open.length > 0) {
        lines.push('', t(lang, 'tk.todayOpen'));
        for (const a of d.open) lines.push(t(lang, 'tk.todayOpenLine', { title: a.title ?? '', name: nameOf(d.names, a.memberId), date: dayLabel(a.createdAt) }));
    }
    if (d.extras.length > 0) {
        lines.push('', t(lang, 'tk.todayExtra'));
        for (const e of d.extras) {
            const what = workOf(lang, e);
            lines.push(t(lang, e.kind === 'ASSIGNED' ? 'tk.todayExtraAssigned' : 'tk.todayExtraSelf', { name: nameOf(d.names, e.memberId), what: shortLabel(what, 80) }));
        }
    }
    if (lines.length === 1) lines.push('', t(lang, 'tk.todayNothing'));
    return { text: lines.join('\n'), keyboard: new InlineKeyboard().text(t(lang, 'tk.btnBack'), 'tk_m') };
}

// ---------- messages to other people ----------

// to the person a manager gave a task to
export function taskAssignedView(lang: Lang, task: ExtraTask, managerName: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'tk.btnAssignedDone', { title: shortLabel(task.title ?? '', 30) }), `tk_d:${task._id}`);
    return { text: t(lang, 'tk.assignedNotice', { name: managerName, title: task.title ?? '' }), keyboard };
}

// to the managers: someone did work nobody asked for
export function taskSelfReportView(lang: Lang, task: ExtraTask, name: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'tk.btnThank'), `tk_ty:${task._id}`);
    const text = task.title ? t(lang, 'tk.selfNoticeTask', { name, title: task.title }) : t(lang, 'tk.selfNotice', { name });
    return { text, keyboard };
}

// what someone did, in a few words: the task's name, else their comment
export function workOf(lang: Lang, task: ExtraTask): string {
    return task.title ?? task.proof?.text ?? t(lang, 'tk.photoOnly');
}

// "I did a task myself": one of the checklist tasks nobody ticked today, or something else
export function taskSelfPickerView(lang: Lang, tasks: BranchTask[]) {
    const keyboard = new InlineKeyboard();
    for (const x of tasks) keyboard.text(`📋 ${shortLabel(x.title)}`, `tk_sp:${x._id}`).row();
    keyboard.text(t(lang, 'tk.btnSelfOther'), 'tk_so').row();
    keyboard.text(t(lang, 'common.cancel'), 'tk_x');
    return { text: t(lang, 'tk.askSelfPick'), keyboard };
}

export function taskAssignedDoneView(lang: Lang, task: ExtraTask, name: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'tk.btnThank'), `tk_ty:${task._id}`);
    return { text: t(lang, 'tk.assignedDoneNotice', { name, title: task.title ?? '' }), keyboard };
}

export interface ShiftSummary {
    name: string;
    from: Date;
    to: Date;
    prioDone: string[];      // the manager's priority tasks this person did
    prioLeft: string[];      // the manager's priority tasks still open for that day
    ticked: string[];        // other checklist tasks this person ticked during the shift
}

// to the managers when someone's shift ends
export function shiftSummaryText(lang: Lang, s: ShiftSummary): string {
    const lines = [t(lang, 'tk.sumTitle', { name: s.name, date: dayLabel(s.from), from: clockOf(s.from), to: clockOf(s.to) })];
    if (s.prioDone.length > 0) lines.push('', t(lang, 'tk.sumPrioDone', { n: s.prioDone.length }), ...s.prioDone.map(x => `⭐ ${x}`));
    if (s.ticked.length > 0) lines.push('', t(lang, 'tk.sumTicked', { n: s.ticked.length }), ...s.ticked.map(x => `✅ ${x}`));
    if (s.prioDone.length === 0 && s.ticked.length === 0) lines.push('', t(lang, 'tk.sumNone'));
    if (s.prioLeft.length > 0) lines.push('', t(lang, 'tk.sumPrioLeft', { n: s.prioLeft.length }), ...s.prioLeft.map(x => `⬜ ${x}`));
    if (s.prioLeft.length === 0 && s.prioDone.length > 0) lines.push('', t(lang, 'tk.sumAllPrio'));
    return lines.join('\n');
}

// ---------- priority tasks: the manager's side ----------

const shortDay = (day: Date) => dayLabel(day).slice(5);   // 12-24

// open priority tasks: due today or overdue, then the ones to come
export function priorityManageView(lang: Lang, today: Date, open: PriorityTask[], upcoming: PriorityTask[]) {
    const lines = [t(lang, 'tk.pTitle')];
    if (open.length === 0 && upcoming.length === 0) lines.push('', t(lang, 'tk.pEmpty'));
    const keyboard = new InlineKeyboard();
    for (const p of [...open, ...upcoming]) {
        const late = new Date(p.day).getTime() < new Date(today).getTime() ? '⚠️ ' : '';
        keyboard.text(`${late}${shortDay(p.day)} · ${shortLabel(p.title, 32)}`, `tk_pi:${p._id}`).row();
    }
    keyboard.text(t(lang, 'tk.btnPrioAdd'), 'tk_pa').row();
    keyboard.text(t(lang, 'tk.btnBack'), 'tk_m');
    return { text: lines.join('\n'), keyboard };
}

export function priorityItemView(lang: Lang, p: PriorityTask, byName: string) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'tk.btnPrioRemove'), `tk_pr:${p._id}`).row()
        .text(t(lang, 'tk.btnBack'), 'tk_p');
    return { text: t(lang, 'tk.pItem', { title: p.title, date: dayLabel(p.day), name: byName }), keyboard };
}

// which day: today, tomorrow, or one of the next two weeks
export function priorityDayView(lang: Lang, title: string, today: Date) {   // title: one task, or the list of picked ones
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'tk.btnToday2'), `tk_pd:${dayLabel(today)}`)
        .text(t(lang, 'tk.btnTomorrow'), `tk_pd:${dayLabel(addDays(today, 1))}`).row();
    for (let i = 2; i <= PRIORITY_DAYS_AHEAD; i++) {
        const day = addDays(today, i);
        keyboard.text(shortDay(day), `tk_pd:${dayLabel(day)}`);
        if ((i - 1) % 4 === 0) keyboard.row();
    }
    keyboard.row().text(t(lang, 'common.cancel'), 'tk_p');
    return { text: t(lang, 'tk.askPrioDay', { title }), keyboard };
}

// to the people already at work when the manager adds tasks for today
export function priorityNoticeView(lang: Lang, added: PriorityTask[], managerName: string) {
    const keyboard = new InlineKeyboard();
    for (const p of added) keyboard.text(`⭐ ${shortLabel(p.title)}`, `tk_pt:${p._id}:m`).row();
    const list = added.map(p => `⭐ ${p.title}`).join('\n');
    return { text: t(lang, 'tk.prioNotice', { name: managerName, list }), keyboard };
}

// what to ask for: checklist tasks (tap to pick, tap again to unpick), or something written by hand
export function priorityPickView(lang: Lang, tasks: BranchTask[], picks: string[]) {
    const keyboard = new InlineKeyboard();
    for (const x of tasks) {
        const on = picks.includes(x._id.toString());
        keyboard.text(`${on ? '☑️' : '⬜'} ${shortLabel(x.title)}`, `tk_ps:${x._id}`).row();
    }
    keyboard.text(t(lang, 'tk.btnPrioWrite'), 'tk_pw').row();
    if (picks.length > 0) keyboard.text(t(lang, 'tk.btnPrioNext', { n: picks.length }), 'tk_pn').row();
    keyboard.text(t(lang, 'common.cancel'), 'tk_p');
    return { text: t(lang, tasks.length > 0 ? 'tk.askPrioPick' : 'tk.askPrioTitle'), keyboard };
}
