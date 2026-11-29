import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';
import { Branch } from '../libs/types/branch';
import { CleaningDeck } from '../schema/CleaningSent.model';

export const DECKS: CleaningDeck[] = ['OTHERS', 'OFFICE', 'HOME'];
export const MAX_WEEKS_BACK = 26;

export interface BranchWeek {
    branch: Branch;
    hasPhotos: Record<CleaningDeck, boolean>;   // employees uploaded photos for the places of this deck
    sent: Record<CleaningDeck, boolean>;        // the deck was sent to the cleaning group
}

const pad = (n: number) => String(n).padStart(2, '0');
const dm = (d: Date) => `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}`;

// one deck of one branch: sent, not sent, or nothing was uploaded so there is nothing to send
const deckText = (lang: Lang, hasPhotos: boolean, sent: boolean) =>
    sent ? t(lang, 'cs.sent') : hasPhotos ? t(lang, 'cs.notSent') : t(lang, 'cs.noPhotos');

// the admin's week: every branch with its three decks (weekStart is Monday, in the Seoul-labeled-as-UTC convention)
export function cleaningStatusView(lang: Lang, weekStart: Date, weeksBack: number, rows: BranchWeek[]) {
    const keyboard = new InlineKeyboard();
    if (weeksBack < MAX_WEEKS_BACK) keyboard.text(t(lang, 'cs.prevWeek'), `cs_w:${weeksBack + 1}`);
    if (weeksBack > 0) keyboard.text(t(lang, 'cs.nextWeek'), `cs_w:${weeksBack - 1}`);

    const blocks = rows.map(r =>
        [`🏢 ${r.branch.name}`, ...DECKS.map(d => `${t(lang, `place.${d}`)}: ${deckText(lang, r.hasPhotos[d], r.sent[d])}`)].join('\n'));
    const to = new Date(weekStart.getTime() + 6 * 86_400_000);
    const text = `${t(lang, 'cs.title', { from: dm(weekStart), to: dm(to) })}\n\n${blocks.length ? blocks.join('\n\n') : t(lang, 'cs.empty')}`;
    return { text, keyboard };
}
