import { Bot } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import InviteService from '../models/Invite.service';
import { MemberType } from '../libs/enums/member.enum';
import { isAdmin } from '../libs/utils/permission';
import { t } from '../libs/i18n';
import { vegDriverCardView, vegDriverRemoveView, vegDriversView } from '../views/index';

const memberService = new MemberService();
const branchService = new BranchService();
const inviteService = new InviteService();

const oid = (text: string) => (Types.ObjectId.isValid(text) ? new Types.ObjectId(text) : null);

// The admin's vegetable drivers (under Storage): invite them, and choose which branches' vegetable orders each one receives.
// A branch has one vegetable driver; a driver can have many branches.
export function vegDriverController(bot: Bot<MyContext>) {

    async function adminActor(ctx: MyContext) {
        const actor = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        if (!actor || !isAdmin(actor)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return null;
        }
        return actor;
    }

    const edit = (ctx: MyContext, view: { text: string; keyboard: any }) =>
        ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});

    async function showList(ctx: MyContext) {
        const [drivers, branches] = [await memberService.getVegDrivers(), await branchService.getAllBranches()];
        const counts = new Map<string, number>();
        for (const b of branches) if (b.vegetableDriverId) counts.set(b.vegetableDriverId.toString(), (counts.get(b.vegetableDriverId.toString()) ?? 0) + 1);
        const view = vegDriversView(ctx.lang, drivers, counts);
        await edit(ctx, view);
    }

    async function showCard(ctx: MyContext, id: Types.ObjectId) {
        const driver = await memberService.getMemberById(id);
        if (!driver || driver.type !== MemberType.VEG_DRIVER) return showList(ctx);
        const view = vegDriverCardView(ctx.lang, driver, await branchService.getAllBranches(), await memberService.getVegDrivers());
        await edit(ctx, view);
    }

    bot.callbackQuery('vd_l', async (ctx) => {
        if (!(await adminActor(ctx))) return;
        await ctx.answerCallbackQuery();
        await showList(ctx);
    });

    bot.callbackQuery('vd_inv', async (ctx) => {
        const actor = await adminActor(ctx);
        if (!actor) return;
        await ctx.answerCallbackQuery();
        const token = await inviteService.createVegDriverInvite(actor._id);
        await ctx.reply(t(ctx.lang, 'vd.inviteCreated', { link: `https://t.me/${ctx.me.username}?start=vdriver_${token}` }));
    });

    bot.callbackQuery(/^vd_c:/, async (ctx) => {
        if (!(await adminActor(ctx))) return;
        const id = oid(ctx.callbackQuery.data.split(':')[1]);
        await ctx.answerCallbackQuery();
        if (id) await showCard(ctx, id);
    });

    // tick or untick a branch for this driver; ticking takes it from the branch's previous driver
    bot.callbackQuery(/^vd_t:/, async (ctx) => {
        if (!(await adminActor(ctx))) return;
        const [driverText, branchText] = ctx.callbackQuery.data.split(':')[1].split(',');
        const driverId = oid(driverText);
        const branchId = oid(branchText);
        const driver = driverId ? await memberService.getMemberById(driverId) : null;
        const branch = branchId ? await branchService.getBranchById(branchId) : null;
        if (!driverId || !branchId || !driver || driver.type !== MemberType.VEG_DRIVER || !branch || branch.guest) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.errorShort') });
            return;
        }
        const mine = branch.vegetableDriverId?.equals(driverId);
        await branchService.setVegetableDriver(branchId, mine ? null : driverId);
        await ctx.answerCallbackQuery();
        await showCard(ctx, driverId);
    });

    bot.callbackQuery(/^vd_x:/, async (ctx) => {
        if (!(await adminActor(ctx))) return;
        const id = oid(ctx.callbackQuery.data.split(':')[1]);
        const driver = id ? await memberService.getMemberById(id) : null;
        if (!driver || driver.type !== MemberType.VEG_DRIVER) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.errorShort') });
        await ctx.answerCallbackQuery();
        await edit(ctx, vegDriverRemoveView(ctx.lang, driver));
    });

    bot.callbackQuery(/^vd_xy:/, async (ctx) => {
        if (!(await adminActor(ctx))) return;
        const id = oid(ctx.callbackQuery.data.split(':')[1]);
        const removed = id ? await memberService.removeVegDriver(id) : null;
        if (!id || !removed) return ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.errorShort') });
        await branchService.clearVegDriver(id);
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'vd.removed', { name: removed.name }) });
        await showList(ctx);
    });
}
