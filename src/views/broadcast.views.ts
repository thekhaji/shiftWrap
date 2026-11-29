import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';

// step 1: whom to write to
export function broadcastAudienceView(lang: Lang) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'bc.employees'), 'bc_a:E').row()
        .text(t(lang, 'bc.managers'), 'bc_a:M').row()
        .text(t(lang, 'common.cancel'), 'bc_x');
    return { text: t(lang, 'bc.pickAudience'), keyboard };
}

// step 2 for managers and their assistants: a ready message, or their own
export function broadcastKindView(lang: Lang) {
    const keyboard = new InlineKeyboard()
        .text(t(lang, 'bc.kindCleaning'), 'bc_k:C').row()
        .text(t(lang, 'bc.kindSuppliers'), 'bc_k:S').row()
        .text(t(lang, 'bc.kindCustom'), 'bc_k:T').row()
        .text(t(lang, 'bs.backShort'), 'bc_back');
    return { text: t(lang, 'bc.pickKind'), keyboard };
}

// the last look before sending
export function broadcastConfirmView(lang: Lang, text: string) {
    const keyboard = new InlineKeyboard().text(t(lang, 'bc.send'), 'bc_send').text(t(lang, 'common.cancel'), 'bc_x');
    return { text, keyboard };
}

// the suppliers the managers should order from now: they deliver on different days, so the admin ticks the ones due
export function broadcastSuppliersView(lang: Lang, suppliers: { key: string; name: string; products: number }[], chosen: Set<string>) {
    const keyboard = new InlineKeyboard();
    for (const s of suppliers) keyboard.text(`${chosen.has(s.key) ? '✅' : '⬜'} ${s.name} (${s.products})`, `bc_s:${s.key}`).row();
    keyboard.text(t(lang, 'bc.continue'), 'bc_sn').row().text(t(lang, 'bs.backShort'), 'bc_sb');
    return { text: t(lang, 'bc.pickSuppliers'), keyboard };
}
