import { InlineKeyboard } from 'grammy';
import { Lang, t } from '../libs/i18n';
import { Branch } from '../libs/types/branch';
import { Member } from '../libs/types/member';

const short = (text: string, max = 26) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// the admin's vegetable drivers, each with how many branches they serve
export function vegDriversView(lang: Lang, drivers: Member[], counts: Map<string, number>) {
    const keyboard = new InlineKeyboard();
    for (const d of drivers) keyboard.text(`${short(d.name)} · ${t(lang, 'vd.branchCount', { n: counts.get(d._id.toString()) ?? 0 })}`, `vd_c:${d._id.toString()}`).row();
    keyboard.text(t(lang, 'vd.invite'), 'vd_inv').row().text(t(lang, 'bs.backShort'), 'st_l:0');
    return { text: `${t(lang, 'vd.title', { n: drivers.length })}${drivers.length ? '' : `\n\n${t(lang, 'vd.empty')}`}`, keyboard };
}

// one driver: tick the branches whose vegetable orders they receive
export function vegDriverCardView(lang: Lang, driver: Member, branches: Branch[], drivers: Member[]) {
    const id = driver._id.toString();
    const keyboard = new InlineKeyboard();
    const nameOf = new Map(drivers.map(d => [d._id.toString(), d.name]));
    const mine: string[] = [];
    for (const b of branches) {
        const owner = b.vegetableDriverId?.toString();
        const isMine = owner === id;
        if (isMine) mine.push(b.name);
        const other = owner && !isMine ? ` (→ ${short(nameOf.get(owner) ?? '—', 12)})` : '';
        keyboard.text(`${isMine ? '✅' : '⬜'} ${short(b.name)}${other}`, `vd_t:${id},${b._id.toString()}`).row();
    }
    keyboard.text(t(lang, 'vd.remove'), `vd_x:${id}`).row().text(t(lang, 'bs.backShort'), 'vd_l');
    return { text: t(lang, 'vd.card', { name: driver.name, phone: driver.phone, branches: mine.length ? mine.join(', ') : t(lang, 'bx.none') }), keyboard };
}

export function vegDriverRemoveView(lang: Lang, driver: Member) {
    const keyboard = new InlineKeyboard().text(t(lang, 'vd.confirmRemove'), `vd_xy:${driver._id.toString()}`).text(t(lang, 'common.cancel'), `vd_c:${driver._id.toString()}`);
    return { text: t(lang, 'vd.removeQ', { name: driver.name }), keyboard };
}
