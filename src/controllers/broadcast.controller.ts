import { Bot } from 'grammy';
import { MyContext } from '../server';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import ProductService from '../models/Product.service';
import CleaningService from '../models/Cleaning.service';
import { isAdmin } from '../libs/utils/permission';
import { currentWeekStartSeoul } from '../libs/utils/date';
import { branchesWithoutCleaningReport, Recipient, SUPPLIERS, supplierLines, uniqueRecipients } from '../libs/utils/broadcast';
import { allLabels, allMenuLabels, DEFAULT_LANG, Lang, t } from '../libs/i18n';
import { broadcastAudienceView, broadcastConfirmView, broadcastKindView, broadcastSuppliersView } from '../views/index';
import { ProductCategory, SUPPLIER_CATEGORY_NAMES } from '../libs/enums/product.enum';

const memberService = new MemberService();
const branchService = new BranchService();
const productService = new ProductService();
const cleaningService = new CleaningService();
const MENU_LABELS = allMenuLabels();

const MAX_TEXT = 3500;           // Telegram allows 4096; leave room
const SEND_DELAY_MS = 50;        // stay well under Telegram's ~30 messages per second
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type Plan = { recipients: Recipient[]; textFor: (r: Recipient) => string; preview: string };

// The admin's "📣 Send message": to every employee, or to the managers and assistants of our branches.
// For managers there are ready messages (cleaning reminder, order from the suppliers) and a free message.
export function broadcastController(bot: Bot<MyContext>) {

    async function isAdminUser(ctx: MyContext) {
        const actor = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        return !!actor && isAdmin(actor);
    }

    async function adminCallback(ctx: MyContext) {
        if (await isAdminUser(ctx)) return true;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
        return false;
    }

    // the managers and assistants of our own branches (a guest restaurant's owner is not one of them)
    async function managersWithBranch(): Promise<Recipient[]> {
        const branches = new Map((await branchService.getAllBranches()).map(b => [b._id.toString(), b]));
        return (await memberService.getActiveManagers())
            .filter(m => m.branchId && branches.has(m.branchId.toString()))
            .map(m => ({ member: m, branch: branches.get(m.branchId!.toString()) }));
    }

    const langOf = (r: Recipient): Lang => r.member.language ?? DEFAULT_LANG;

    // who would get the message, the text each one gets, and the preview the admin reads. null = nothing to send (with the reason).
    async function buildPlan(ctx: MyContext): Promise<Plan | { empty: 'bc.nobody' | 'bc.cleaningNone' | 'bc.suppliersNone' }> {
        const b = ctx.session.broadcast!;
        const text = b.text ?? '';

        if (b.audience === 'EMPLOYEES' || b.kind === 'CUSTOM') {
            const recipients = uniqueRecipients(b.audience === 'EMPLOYEES'
                ? (await memberService.getActiveEmployees()).map(member => ({ member }))
                : await managersWithBranch());
            if (recipients.length === 0) return { empty: 'bc.nobody' };
            return { recipients, textFor: () => text, preview: t(ctx.lang, 'bc.preview', { n: recipients.length, text }) };
        }

        if (b.kind === 'CLEANING') {
            // only branches that sent none of the three decks this week are reminded
            const week = currentWeekStartSeoul();
            const sent = (await cleaningService.getSentForWeek(week)).map(s => s.branchId.toString());
            const due = branchesWithoutCleaningReport(await branchService.getAllBranches(), sent);
            if (due.length === 0) return { empty: 'bc.cleaningNone' };
            const dueIds = new Set(due.map(d => d._id.toString()));
            const recipients = uniqueRecipients((await managersWithBranch()).filter(r => dueIds.has(r.branch!._id.toString())));
            if (recipients.length === 0) return { empty: 'bc.nobody' };
            const names = [...new Set(recipients.map(r => r.branch!.name))].join(', ');
            return {
                recipients,
                textFor: (r) => t(langOf(r), 'bc.msg.cleaning'),
                preview: t(ctx.lang, 'bc.previewCleaning', { n: recipients.length, branches: names, text: t(ctx.lang, 'bc.msg.cleaning') }),
            };
        }

        // suppliers: only the ones the admin ticked; every branch can order all their products, so everybody gets the same list
        const lines = supplierLines(await productService.getAllActiveProducts(), (b.suppliers ?? []) as ProductCategory[]);
        if (lines.length === 0) return { empty: 'bc.suppliersNone' };
        const recipients = uniqueRecipients(await managersWithBranch());
        if (recipients.length === 0) return { empty: 'bc.nobody' };
        const build = (lang: Lang) =>
            t(lang, 'bc.msg.suppliers', { list: lines.map(l => t(lang, 'bc.msg.supplierLine', { supplier: l.supplier, products: l.names.join(', ') })).join('\n') });
        return {
            recipients,
            textFor: (r) => build(langOf(r)),
            preview: t(ctx.lang, 'bc.previewSuppliers', { n: recipients.length, text: build(ctx.lang) }),
        };
    }

    async function showPreview(ctx: MyContext, asNew: boolean) {
        const plan = await buildPlan(ctx);
        if ('empty' in plan) {
            ctx.session.broadcast = undefined;
            if (asNew) await ctx.reply(t(ctx.lang, plan.empty));
            else await ctx.editMessageText(t(ctx.lang, plan.empty)).catch(() => {});
            return;
        }
        ctx.session.broadcast!.step = 'confirm';
        const view = broadcastConfirmView(ctx.lang, plan.preview);
        if (asNew) await ctx.reply(view.text, { reply_markup: view.keyboard });
        else await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.hears(allLabels('menu.broadcast'), async (ctx) => {
        if (!(await isAdminUser(ctx))) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        ctx.session.broadcast = undefined;
        const view = broadcastAudienceView(ctx.lang);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    bot.callbackQuery('bc_x', async (ctx) => {
        ctx.session.broadcast = undefined;
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.deleteMessage().catch(() => {});
    });

    bot.callbackQuery('bc_back', async (ctx) => {
        if (!(await adminCallback(ctx))) return;
        ctx.session.broadcast = undefined;
        await ctx.answerCallbackQuery();
        const view = broadcastAudienceView(ctx.lang);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^bc_a:/, async (ctx) => {
        if (!(await adminCallback(ctx))) return;
        const audience = ctx.callbackQuery.data.split(':')[1] === 'E' ? 'EMPLOYEES' : 'MANAGERS';
        await ctx.answerCallbackQuery();
        if (audience === 'EMPLOYEES') {
            // employees: the admin writes the message
            ctx.session.broadcast = { audience, kind: 'CUSTOM', step: 'text' };
            await ctx.editMessageText(t(ctx.lang, 'bc.askText')).catch(() => {});
            return;
        }
        ctx.session.broadcast = { audience, step: 'kind' };
        const view = broadcastKindView(ctx.lang);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    bot.callbackQuery(/^bc_k:/, async (ctx) => {
        const b = ctx.session.broadcast;
        if (!(await adminCallback(ctx))) return;
        if (!b || b.audience !== 'MANAGERS') return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xo.expired') });
        const key = ctx.callbackQuery.data.split(':')[1];
        b.kind = key === 'C' ? 'CLEANING' : key === 'S' ? 'SUPPLIERS' : 'CUSTOM';
        await ctx.answerCallbackQuery();
        if (b.kind === 'CUSTOM') {
            b.step = 'text';
            await ctx.editMessageText(t(ctx.lang, 'bc.askText')).catch(() => {});
            return;
        }
        if (b.kind === 'SUPPLIERS') {
            b.step = 'suppliers';
            b.suppliers = [];
            await showSuppliers(ctx);
            return;
        }
        await showPreview(ctx, false);
    });

    // the suppliers that have products, to tick
    async function showSuppliers(ctx: MyContext) {
        const products = await productService.getAllActiveProducts();
        const available = SUPPLIERS.map(c => ({ key: c as string, name: SUPPLIER_CATEGORY_NAMES[c]!, products: products.filter(p => p.category === c).length })).filter(x => x.products > 0);
        if (available.length === 0) {
            ctx.session.broadcast = undefined;
            await ctx.editMessageText(t(ctx.lang, 'bc.suppliersNone')).catch(() => {});
            return;
        }
        const view = broadcastSuppliersView(ctx.lang, available, new Set(ctx.session.broadcast!.suppliers));
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.callbackQuery(/^bc_s:/, async (ctx) => {
        const b = ctx.session.broadcast;
        if (!(await adminCallback(ctx))) return;
        if (!b || b.step !== 'suppliers') return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xo.expired') });
        const key = ctx.callbackQuery.data.split(':')[1];
        if (!SUPPLIERS.includes(key as ProductCategory)) return ctx.answerCallbackQuery();
        const chosen = b.suppliers ?? [];
        b.suppliers = chosen.includes(key) ? chosen.filter(k => k !== key) : [...chosen, key];
        await ctx.answerCallbackQuery();
        await showSuppliers(ctx);
    });

    bot.callbackQuery('bc_sn', async (ctx) => {
        const b = ctx.session.broadcast;
        if (!(await adminCallback(ctx))) return;
        if (!b || b.step !== 'suppliers') return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xo.expired') });
        if (!b.suppliers?.length) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'bc.needSupplier'), show_alert: true });
        await ctx.answerCallbackQuery();
        await showPreview(ctx, false);
    });

    bot.callbackQuery('bc_sb', async (ctx) => {
        const b = ctx.session.broadcast;
        if (!(await adminCallback(ctx))) return;
        if (!b) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xo.expired') });
        b.step = 'kind';
        b.kind = undefined;
        await ctx.answerCallbackQuery();
        const view = broadcastKindView(ctx.lang);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // the admin's own words, for employees or managers
    bot.on('message:text', async (ctx, next) => {
        const b = ctx.session.broadcast;
        if (!b || b.step !== 'text') return next();
        const text = ctx.message.text.trim();
        if (MENU_LABELS.has(text) || !(await isAdminUser(ctx))) {
            ctx.session.broadcast = undefined;
            return next();
        }
        if (!text || text.length > MAX_TEXT) {
            await ctx.reply(t(ctx.lang, 'bc.badText', { max: MAX_TEXT }));
            return;
        }
        b.text = text;
        await showPreview(ctx, true);
    });

    bot.callbackQuery('bc_send', async (ctx) => {
        const b = ctx.session.broadcast;
        if (!(await adminCallback(ctx))) return;
        if (!b || b.step !== 'confirm') return ctx.answerCallbackQuery({ text: t(ctx.lang, 'xo.expired'), show_alert: true });
        const plan = await buildPlan(ctx);   // recomputed: the people may have changed since the preview
        ctx.session.broadcast = undefined;   // a second tap finds nothing to send
        if ('empty' in plan) {
            await ctx.answerCallbackQuery();
            await ctx.editMessageText(t(ctx.lang, plan.empty)).catch(() => {});
            return;
        }
        await ctx.answerCallbackQuery();
        await ctx.editMessageText(t(ctx.lang, 'bc.sending', { n: plan.recipients.length })).catch(() => {});

        let ok = 0;
        for (const r of plan.recipients) {
            const sent = await ctx.api.sendMessage(r.member.telegramId, plan.textFor(r)).then(() => true)
                .catch((err) => { console.error(`broadcast to ${r.member.telegramId} failed: ${err.description ?? err.message}`); return false; });
            if (sent) ok++;
            await sleep(SEND_DELAY_MS);
        }
        const failed = plan.recipients.length - ok;
        await ctx.reply(`${t(ctx.lang, 'bc.done', { ok, total: plan.recipients.length })}${failed > 0 ? `\n${t(ctx.lang, 'bc.failedNote', { failed })}` : ''}`);
    });
}
