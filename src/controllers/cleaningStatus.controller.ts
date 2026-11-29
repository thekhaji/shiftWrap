import { Bot } from 'grammy';
import { MyContext } from '../server';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import CleaningService, { DECK_PLACES } from '../models/Cleaning.service';
import { CleaningDeck } from '../schema/CleaningSent.model';
import { CleaningPlace } from '../libs/enums/cleaning.enum';
import { isAdmin } from '../libs/utils/permission';
import { currentWeekStartSeoul } from '../libs/utils/date';
import { allLabels, t } from '../libs/i18n';
import { BranchWeek, cleaningStatusView, MAX_WEEKS_BACK } from '../views/index';

const memberService = new MemberService();
const branchService = new BranchService();
const cleaningService = new CleaningService();

const deckOf = (place: CleaningPlace): CleaningDeck => (DECK_PLACES.OFFICE.includes(place) ? 'OFFICE' : DECK_PLACES.HOME.includes(place) ? 'HOME' : 'OTHERS');

// The admin's weekly view of the cleaning decks: which of the three each branch sent to its group, who sent it and when.
export function cleaningStatusController(bot: Bot<MyContext>) {

    const weekStartOf = (weeksBack: number) => new Date(currentWeekStartSeoul().getTime() - weeksBack * 7 * 86_400_000);

    async function load(weeksBack: number) {
        const weekStart = weekStartOf(weeksBack);
        const [branches, pairs, sends] = await Promise.all([
            branchService.getAllBranches(), cleaningService.getPairsForWeek(weekStart), cleaningService.getSentForWeek(weekStart),
        ]);
        const rows: BranchWeek[] = branches.sort((a, b) => a.name.localeCompare(b.name)).map(branch => {
            const row: BranchWeek = { branch, hasPhotos: { OTHERS: false, OFFICE: false, HOME: false }, sent: { OTHERS: false, OFFICE: false, HOME: false } };
            for (const p of pairs) if (p.branchId.equals(branch._id)) row.hasPhotos[deckOf(p.place)] = true;
            for (const s of sends) if (s.branchId.equals(branch._id)) row.sent[s.deck] = true;
            return row;
        });
        return { weekStart, rows };
    }

    async function admin(ctx: MyContext, callback: boolean) {
        const actor = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        if (!actor || !isAdmin(actor)) {
            if (callback) await (ctx as any).answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            else await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return false;
        }
        return true;
    }

    async function showWeek(ctx: MyContext, weeksBack: number, asNew: boolean) {
        const { weekStart, rows } = await load(weeksBack);
        const view = cleaningStatusView(ctx.lang, weekStart, weeksBack, rows);
        if (asNew) await ctx.reply(view.text, { reply_markup: view.keyboard });
        else await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    }

    bot.hears(allLabels('menu.cleaningStatus'), async (ctx) => {
        if (!(await admin(ctx, false))) return;
        await showWeek(ctx, 0, true);
    });

    bot.callbackQuery(/^cs_w:/, async (ctx) => {
        if (!(await admin(ctx, true))) return;
        const weeksBack = Math.min(MAX_WEEKS_BACK, Math.max(0, Number(ctx.callbackQuery.data.split(':')[1]) || 0));
        await ctx.answerCallbackQuery();
        await showWeek(ctx, weeksBack, false);
    });
}
