import { Api, Bot, InlineKeyboard, InputFile } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import DocumentService from '../models/Document.service';
import { DocFile, EmployeeDocument } from '../schema/EmployeeDocument.model';
import { Member } from '../libs/types/member';
import { MemberStatus, MemberType } from '../libs/enums/member.enum';
import { allLabels, DEFAULT_LANG, Lang, t } from '../libs/i18n';
import { branchIsGuest } from '../libs/utils/expressAccess';
import { hasManagerPermission, isAssistant, isBossOrAdmin, isSalaryManagerOf } from '../libs/utils/permission';
import { nowInSeoul } from '../libs/utils/time';
import {
    daysLeft, DOC_PARTS, docDateProblem, docDateText, docExtension, DocKind, dueReminder, isDocKind, MAX_DOC_BYTES, parseDocDate, seoulToday,
} from '../libs/utils/documents';
import {
    docAskView, docBranchPickerView, docKindName, docListView, docMemberView, docStatusText, myDocsView, myDocView,
} from '../views/document.views';

const memberService = new MemberService();
const branchService = new BranchService();
const documentService = new DocumentService();

const REMINDER_CHECK_MS = 60 * 60 * 1000;
const ORPHAN_CHECK_MS = 6 * 60 * 60 * 1000;
const REMIND_FROM_HOUR = 9;    // reminders are sent in the day, Seoul time
const REMIND_UNTIL_HOUR = 21;

const langOf = (m: Member) => m.language ?? DEFAULT_LANG;

// Everyone who works for us keeps their papers in the bot: employees, managers, assistants and drivers.
// Not bosses or admins, and not the owner of a guest restaurant (not our employee).
export async function keepsDocuments(member: Member | null): Promise<boolean> {
    if (!member || member.status !== MemberStatus.ACTIVE) return false;
    if (member.type === MemberType.DRIVER || member.type === MemberType.VEG_DRIVER || member.type === MemberType.USER) return true;
    return member.type === MemberType.MANAGER && !(await branchIsGuest(member.branchId));
}

// bosses and admins see everyone's papers; the main manager of a branch (not an assistant) sees the people of their branch
function canSeeDocsOf(actor: Member, member: Member): boolean {
    if (isBossOrAdmin(actor)) return true;
    return !!member.branchId && isSalaryManagerOf(actor, member.branchId.toString());
}

const canOpenOverview = (actor: Member) => isBossOrAdmin(actor) || (hasManagerPermission(actor) && !isAssistant(actor));

// who is told about someone's paper running out: the main manager of their branch, or with none (or a driver) bosses and admins
async function overseersOf(member: Member): Promise<Member[]> {
    const managers = member.branchId
        ? (await memberService.getManagersByBranch(member.branchId)).filter(m => !isAssistant(m) && !m._id.equals(member._id) && m.status === MemberStatus.ACTIVE)
        : [];
    return managers.length ? managers : memberService.getBossesAndAdmins();
}

const isPhotoMime = (mime: string) => mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';

// sends the stored files of a paper, each with its name and end date as the caption
async function sendDocFiles(api: Api, chatId: number, lang: Lang, doc: EmployeeDocument, owner?: string) {
    for (const file of doc.files) {
        const part = file.part === 'file' ? '' : ` (${t(lang, `doc.part.${file.part}`)})`;
        const caption = `${owner ? `${owner} · ` : ''}${docKindName(lang, doc.kind)}${part}\n${docStatusText(lang, doc)}`;
        const full = documentService.absolutePath(file.path);
        if (!full || !(await documentService.fileExists(file.path))) {
            await api.sendMessage(chatId, t(lang, 'doc.fileMissing', { kind: docKindName(lang, doc.kind) })).catch(() => {});
            continue;
        }
        const input = new InputFile(full);
        const sent = isPhotoMime(file.mime) ? api.sendPhoto(chatId, input, { caption }) : api.sendDocument(chatId, input, { caption });
        await sent.catch((err) => console.error(`sending document file to ${chatId} failed:`, err));
    }
}

export function documentController(bot: Bot<MyContext>) {

    async function actorOf(ctx: MyContext) {
        return ctx.from ? memberService.getMemberByTelegramId(ctx.from.id) : null;
    }

    async function showMine(ctx: MyContext, member: Member, edit = false) {
        const view = myDocsView(ctx.lang, await documentService.forMember(member._id));
        if (edit) await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => ctx.reply(view.text, { reply_markup: view.keyboard }));
        else await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    // forgets an upload in progress and deletes the files it had already stored
    async function dropUpload(ctx: MyContext) {
        const s = ctx.session.docUpload;
        ctx.session.docUpload = undefined;
        for (const f of s?.files ?? []) await documentService.removeFile(f.path);
    }

    async function startUpload(ctx: MyContext, kind: DocKind) {
        await dropUpload(ctx);
        const first = DOC_PARTS[kind][0];
        ctx.session.docUpload = { kind, step: first, files: [] };
        const view = docAskView(ctx.lang, kind, first);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    // ---------- the employee's own papers ----------

    bot.hears(allLabels('menu.myDocs'), async (ctx) => {
        const member = await actorOf(ctx);
        if (!member || !(await keepsDocuments(member))) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        await showMine(ctx, member);
    });

    bot.callbackQuery('dc_h', async (ctx) => {
        await ctx.answerCallbackQuery();
        const member = await actorOf(ctx);
        if (member && await keepsDocuments(member)) await showMine(ctx, member, true);
    });

    // one of their papers: shown with a button to replace it, or asked for straight away when there is none yet
    bot.callbackQuery(/^dc_m:/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const kind = ctx.callbackQuery.data.slice('dc_m:'.length);
        const member = await actorOf(ctx);
        if (!member || !isDocKind(kind) || !(await keepsDocuments(member))) return;
        const doc = await documentService.get(member._id, kind);
        if (!doc) {
            await startUpload(ctx, kind);
            return;
        }
        await sendDocFiles(ctx.api, ctx.from.id, ctx.lang, doc);
        const view = myDocView(ctx.lang, kind, doc);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery(/^dc_u:/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const kind = ctx.callbackQuery.data.slice('dc_u:'.length);
        const member = await actorOf(ctx);
        if (!member || !isDocKind(kind) || !(await keepsDocuments(member))) return;
        await startUpload(ctx, kind);
    });

    bot.callbackQuery('dc_x', async (ctx) => {
        await dropUpload(ctx);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.editMessageReplyMarkup().catch(() => {});
    });

    // the photos / files and then the end date, step by step
    bot.on(['message:photo', 'message:document', 'message:text'], async (ctx, next) => {
        const s = ctx.session.docUpload;
        if (!s) return next();
        const member = await actorOf(ctx);
        if (!member || !(await keepsDocuments(member))) {
            await dropUpload(ctx);
            return next();
        }

        if (s.step === 'date') {
            const text = ctx.message.text;
            if (!text) {
                const view = docAskView(ctx.lang, s.kind, 'date');
                await ctx.reply(view.text, { reply_markup: view.keyboard });
                return;
            }
            const date = parseDocDate(text);
            const problem = date ? docDateProblem(date) : null;
            if (!date || problem) {
                await ctx.reply(t(ctx.lang, !date ? 'doc.badDate' : problem === 'past' ? 'doc.pastDate' : 'doc.farDate'));
                return;
            }
            const doc = await documentService.replace(member._id, s.kind, s.files, date);
            ctx.session.docUpload = undefined;   // the files now belong to the stored paper
            await ctx.reply(t(ctx.lang, 'doc.saved', { kind: docKindName(ctx.lang, s.kind), date: docDateText(doc.expiresAt) }));
            await showMine(ctx, member);
            return;
        }

        // a picture or PDF for the part asked for
        const msg = ctx.message;
        const photo = msg.photo?.length ? msg.photo[msg.photo.length - 1] : undefined;
        const mime = photo ? 'image/jpeg' : msg.document?.mime_type?.toLowerCase();
        const ext = docExtension(mime);
        const fileId = photo?.file_id ?? msg.document?.file_id;
        const size = photo?.file_size ?? msg.document?.file_size ?? 0;
        if (!fileId || !ext || !mime || size > MAX_DOC_BYTES) {
            await ctx.reply(t(ctx.lang, 'doc.badFile'));
            return;
        }
        let saved: DocFile;
        try {
            saved = { part: s.step, mime, path: await documentService.saveFromTelegram(ctx.api, member._id, s.kind, s.step, fileId, ext) };
        } catch (err) {
            console.error(`saving ${s.kind} of ${member._id} failed:`, err);
            await ctx.reply(t(ctx.lang, 'doc.saveFailed'));
            return;
        }
        s.files = [...s.files.filter(f => f.part !== s.step), saved];
        const parts = DOC_PARTS[s.kind];
        const nextPart = parts[parts.indexOf(s.step) + 1];
        s.step = nextPart ?? 'date';
        const view = docAskView(ctx.lang, s.kind, s.step);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    // ---------- bosses, admins and main managers: everyone's papers ----------

    async function showList(ctx: MyContext, group: string, members: Member[]) {
        const docs = await documentService.forMembers(members.map(m => m._id));
        const view = docListView(ctx.lang, group, members, docs);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    }

    bot.hears(allLabels('menu.docs'), async (ctx) => {
        const actor = await actorOf(ctx);
        if (!actor || !canOpenOverview(actor)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        if (isBossOrAdmin(actor)) {
            const view = docBranchPickerView(ctx.lang, await branchService.getAllBranches());
            await ctx.reply(view.text, { reply_markup: view.keyboard });
            return;
        }
        const branch = await branchService.getBranchById(actor.branchId!);
        await showList(ctx, branch?.name ?? '', await memberService.getActiveMembersByBranch(actor.branchId!));
    });

    bot.callbackQuery(/^dc_b:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const target = ctx.callbackQuery.data.slice('dc_b:'.length);
        if (!actor || !isBossOrAdmin(actor)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        await ctx.answerCallbackQuery();
        if (target === 'drivers') {
            const drivers = [...await memberService.getDrivers(), ...await memberService.getVegDrivers()];
            await showList(ctx, t(ctx.lang, 'doc.btnDrivers'), drivers);
            return;
        }
        if (!Types.ObjectId.isValid(target)) return;
        const branch = await branchService.getBranchById(new Types.ObjectId(target));
        if (branch) await showList(ctx, branch.name, await memberService.getActiveMembersByBranch(branch._id));
    });

    // one person's papers: the summary, then every stored file
    bot.callbackQuery(/^dc_v:/, async (ctx) => {
        const actor = await actorOf(ctx);
        const id = ctx.callbackQuery.data.slice('dc_v:'.length);
        const member = Types.ObjectId.isValid(id) ? await memberService.getMemberById(new Types.ObjectId(id)) : null;
        if (!actor || !member || !canSeeDocsOf(actor, member)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        await ctx.answerCallbackQuery();
        const docs = await documentService.forMember(member._id);
        await ctx.reply(docMemberView(ctx.lang, member, docs));
        for (const doc of docs) await sendDocFiles(ctx.api, ctx.from.id, ctx.lang, doc, member.name);
    });
}

// ---------- reminders: 30 and 7 days before the end date, and on the day ----------

export async function sendDocumentReminders(api: Api, today: Date = seoulToday()): Promise<number> {
    let sent = 0;
    for (const doc of await documentService.endingBy(today)) {
        const due = dueReminder(doc.expiresAt, doc.remindedDays, today);
        if (due === null) continue;
        const member = await memberService.getMemberById(doc.memberId);
        if (!(await keepsDocuments(member))) continue;   // left, blocked, or now a boss: nobody to remind
        if (!(await documentService.claimReminder(doc._id, doc.expiresAt, due))) continue;

        const date = docDateText(doc.expiresAt);
        const n = Math.max(0, daysLeft(doc.expiresAt, today));
        const lang = langOf(member!);
        const ownKeyboard = new InlineKeyboard().text(t(lang, 'doc.btnReplace'), `dc_u:${doc.kind}`);
        await api.sendMessage(member!.telegramId,
            t(lang, due === 0 ? 'doc.remind.employee0' : 'doc.remind.employee', { kind: docKindName(lang, doc.kind), date, n, menu: t(lang, 'menu.myDocs') }),
            { reply_markup: ownKeyboard })
            .catch((err) => console.error(`document reminder to ${member!.telegramId} failed:`, err));

        for (const o of await overseersOf(member!)) {
            const l = langOf(o);
            await api.sendMessage(o.telegramId,
                t(l, due === 0 ? 'doc.remind.manager0' : 'doc.remind.manager', { name: member!.name, kind: docKindName(l, doc.kind), date, n }),
                { reply_markup: new InlineKeyboard().text(t(l, 'doc.btnView'), `dc_v:${member!._id}`) })
                .catch((err) => console.error(`document reminder to ${o.telegramId} failed:`, err));
        }
        sent++;
    }
    return sent;
}

export function startDocumentReminders(bot: Bot<MyContext>) {
    async function remind() {
        const hour = nowInSeoul().getUTCHours();
        if (hour < REMIND_FROM_HOUR || hour >= REMIND_UNTIL_HOUR) return;
        await sendDocumentReminders(bot.api).catch((err) => console.error('document reminder run failed:', err));
    }
    async function clean() {
        await documentService.deleteOrphans().catch((err) => console.error('document file clean-up failed:', err));
    }
    remind();
    clean();
    setInterval(remind, REMINDER_CHECK_MS).unref();
    setInterval(clean, ORPHAN_CHECK_MS).unref();
}
