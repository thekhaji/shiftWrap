// Employees' papers: reading the end date they type, and when each reminder is due.
import test from 'node:test';
import assert from 'node:assert/strict';
import { daysLeft, docDateProblem, docDateText, docExtension, docState, dueReminder, parseDocDate } from '../libs/utils/documents';

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const today = day(2027, 1, 10);

test('the end date is read in the ways people type it', () => {
    for (const text of ['31.12.2027', '31/12/2027', '31-12-2027', '2027-12-31', ' 31.12.27 ', '2027.12.31']) {
        assert.deepEqual(parseDocDate(text), day(2027, 12, 31), text);
    }
    assert.deepEqual(parseDocDate('5.3.2028'), day(2028, 3, 5));
    for (const bad of ['31.02.2027', '2027', 'next year', '12.31.2027', '00.01.2027', '']) assert.equal(parseDocDate(bad), null, bad);
    assert.equal(docDateText(day(2028, 3, 5)), '05.03.2028');
});

test('a date that has passed, or decades away, is refused', () => {
    assert.equal(docDateProblem(day(2027, 1, 9), today), 'past');
    assert.equal(docDateProblem(day(2027, 1, 10), today), null);   // valid through today
    assert.equal(docDateProblem(day(2050, 1, 1), today), null);
    assert.equal(docDateProblem(day(2058, 1, 1), today), 'tooFar');
});

test('a paper is valid, ending within 30 days, expired, or missing', () => {
    assert.equal(docState(undefined, today), 'missing');
    assert.equal(docState(day(2027, 3, 1), today), 'valid');
    assert.equal(docState(day(2027, 2, 9), today), 'soon');      // 30 days left
    assert.equal(docState(day(2027, 1, 10), today), 'soon');     // the last day
    assert.equal(docState(day(2027, 1, 9), today), 'expired');
    assert.equal(daysLeft(day(2027, 2, 9), today), 30);
});

test('reminders go out 30 days before, 7 days before and on the day, each once', () => {
    const end = day(2027, 3, 1);
    const on = (offset: number) => new Date(end.getTime() - offset * 86_400_000);
    assert.equal(dueReminder(end, undefined, on(31)), null);
    assert.equal(dueReminder(end, undefined, on(30)), 30);
    assert.equal(dueReminder(end, 30, on(29)), null);          // already sent
    assert.equal(dueReminder(end, 30, on(8)), null);
    assert.equal(dueReminder(end, 30, on(7)), 7);
    assert.equal(dueReminder(end, 7, on(1)), null);
    assert.equal(dueReminder(end, 7, on(0)), 0);
    assert.equal(dueReminder(end, 0, on(-5)), null);           // expired: told once, not every day
    // entered late, 5 days before the end: only the 7-day one, not the 30-day one as well
    assert.equal(dueReminder(end, undefined, on(5)), 7);
    // the bot was off on the day itself: the expiry message still goes out later
    assert.equal(dueReminder(end, 7, on(-2)), 0);
});

test('only pictures and PDFs are taken', () => {
    assert.equal(docExtension('image/jpeg'), 'jpg');
    assert.equal(docExtension('application/PDF'), 'pdf');
    assert.equal(docExtension('image/heic'), 'heic');
    assert.equal(docExtension('application/zip'), null);
    assert.equal(docExtension(undefined), null);
});

test('every document text exists in every language', async () => {
    const { t } = await import('../libs/i18n');
    for (const lang of ['uz', 'tr', 'en', 'ko'] as const) {
        for (const kind of ['ID_CARD', 'WORK_PERMIT', 'HEALTH'] as const) assert.ok(t(lang, `doc.kind.${kind}`), lang);
        const text = t(lang, 'doc.remind.employee', { kind: 'X', date: '01.03.2027', n: 7, menu: t(lang, 'menu.myDocs') });
        assert.ok(text.includes('01.03.2027') && text.includes('7') && text.includes(t(lang, 'menu.myDocs')), lang);
        assert.ok(t(lang, 'doc.remind.manager', { name: 'Jiho', kind: 'X', date: 'D', n: 7 }).includes('Jiho'), lang);
    }
});
