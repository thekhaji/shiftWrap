import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import { formatHours, shiftMinutes } from '../libs/utils/time';
import ReportService from '../models/Report.service';

// a shift as the database stores it: Seoul wall-clock time in UTC fields, with seconds
const at = (day: number, h: number, m: number, s = 0) => new Date(Date.UTC(2026, 10, day, h, m, s));

test('check-in and check-out are rounded to the nearest hour', async () => {
    const { roundToHour } = await import('../libs/utils/time');
    const hm = (d: Date) => `${d.getUTCDate()} ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    assert.equal(hm(roundToHour(at(14, 9, 12))), '14 9:00');
    assert.equal(hm(roundToHour(at(14, 8, 47))), '14 9:00');
    assert.equal(hm(roundToHour(at(14, 9, 29, 59))), '14 9:00');   // seconds don't count
    assert.equal(hm(roundToHour(at(14, 9, 30))), '14 10:00');
    assert.equal(hm(roundToHour(at(14, 23, 40))), '15 0:00');      // into the next day
});

test('a shift is measured between the rounded times, like the From and To columns', () => {
    // 19:07 -> 06:58 the next day prints as 19:00 -> 07:00: 12 hours
    assert.equal(shiftMinutes(at(14, 19, 7, 10), at(15, 6, 58, 50)), 12 * 60);
    // 19:11 -> 02:55 prints as 19:00 -> 03:00: 8 hours
    assert.equal(shiftMinutes(at(19, 19, 11, 55), at(20, 2, 55, 5)), 8 * 60);
    // 09:12 -> 09:25 rounds to the same hour: nothing
    assert.equal(shiftMinutes(at(19, 9, 12), at(19, 9, 25)), 0);
});

test('hours never wrap at 24', () => {
    assert.equal(formatHours(5637), '93:57');
    assert.equal(formatHours(0), '0:00');
    assert.equal(formatHours(1440), '24:00');
});

test('the printed rows add up to the printed total, and the wage follows from it', async () => {
    const memberId = new Types.ObjectId();
    const shifts = [
        [at(1, 19, 26), at(2, 2, 1)], [at(3, 19, 2), at(4, 2, 4)], [at(6, 19, 4), at(7, 5, 59)], [at(7, 18, 58), at(8, 7, 7)],
        [at(8, 19, 2), at(9, 1, 52)], [at(9, 15, 58), at(10, 2, 19)], [at(10, 19, 26), at(11, 3, 32)], [at(13, 1, 2), at(13, 2, 25)],
        [at(13, 19, 19), at(14, 6, 20)], [at(14, 19, 7, 10), at(15, 6, 58, 50)], [at(19, 19, 11, 55), at(20, 2, 55, 5)],
    ].map(([checkIn, checkOut]) => ({ _id: new Types.ObjectId(), memberId, branchId: new Types.ObjectId(), checkIn, checkOut, hourlyRate: 10400 }));

    const member = { _id: memberId, name: 'Fara', hourlyRate: 10400 } as any;
    const minutes = shifts.reduce((sum, s) => sum + shiftMinutes(s.checkIn, s.checkOut), 0);
    assert.equal(minutes, 95 * 60);   // every shift rounded to whole hours: 95:00

    // the report an employee or manager downloads: From / To are plain "HH:00" text (no date), each row's
    // Total Hours is a whole number, and the total is the sum of those rows
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await new ReportService().generateReportFile(member, shifts as any, 2026, 11)) as any);
    const cells = new Map<string, unknown>();
    let rowHours = 0;
    book.worksheets[0].eachRow(row => {
        cells.set(String(row.getCell(1).value), row.getCell(5).value);
        if (typeof row.getCell(1).value === 'number' && row.getCell(5).value !== null) {
            assert.match(String(row.getCell(3).value), /^\d{2}:00$/);
            assert.match(String(row.getCell(4).value), /^\d{2}:00$/);
            assert.ok(Number.isInteger(row.getCell(5).value), String(row.getCell(5).value));
            rowHours += row.getCell(5).value as number;
        }
    });
    assert.equal(rowHours, 95);
    assert.equal(cells.get('Total Worked Hours'), 95);
    assert.equal(cells.get('Total wage'), Math.round((minutes / 60) * 10400));   // 988000

    // the file to fill in keeps a live total
    const editable = new ExcelJS.Workbook();
    await editable.xlsx.load((await new ReportService().generateSubmissionFile(member, shifts as any, new Types.ObjectId().toString(), 2026, 11)) as any);
    let formula: unknown;
    editable.worksheets[0].eachRow(row => { if (row.getCell(1).value === 'Total Worked Hours') formula = (row.getCell(5).value as any)?.formula; });
    assert.match(String(formula), /^SUM\(E\d+:E\d+\)$/);
    // each day's hours are worked out the bot's way: both times rounded to the hour, then the difference
    let dayFormula: unknown, dayResult: unknown;
    editable.worksheets[0].eachRow(row => {
        if (row.getCell(1).value === 1 && row.getCell(3).value) { dayFormula = (row.getCell(5).value as any)?.formula; dayResult = (row.getCell(5).value as any)?.result; }
    });
    assert.match(String(dayFormula), /ROUND\(HOUR\(D\d+\)\+MINUTE\(D\d+\)\/60,0\)/);
    assert.equal(dayResult, 7);   // 19:26 -> 19:00, 02:01 -> 02:00 next day
});

test('the manager submitting for an employee gets texts in every language', async () => {
    const { t } = await import('../libs/i18n');
    for (const lang of ['uz', 'tr', 'en', 'ko'] as const) {
        assert.ok(t(lang, 'sub.captionFor', { name: 'Jiho', month: 'Nov', year: 2026, branch: 'Seoul 1' }).includes('Jiho'), lang);
        assert.ok(t(lang, 'sub.submittedFor', { name: 'Jiho', hours: '93:57' }).includes('93:57'), lang);
        assert.ok(t(lang, 'sub.forEmployee', { month: 'Nov', year: 2026, hours: '93:57' }).includes('93:57'), lang);
    }
});

test('a branch file builds even with two employees of the same name, or names Excel does not allow', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const branchId = new Types.ObjectId();
    const person = (name: string) => ({ _id: new Types.ObjectId(), name, hourlyRate: 10000 }) as any;
    const members = [person('Abdulaziz'), person('Abdulaziz'), person('ABDULAZIZ'), person('Ali/Veli'), person('   '), person('A'.repeat(40)), person('A'.repeat(40))];
    const shiftsByMember = new Map(members.map(m => [m._id.toString(), [{ _id: new Types.ObjectId(), memberId: m._id, branchId, checkIn: at(2, 19, 0), checkOut: at(3, 2, 0), hourlyRate: 10000 }]]));

    const buffer = await new ReportService().generateBranchReportFile(members, shiftsByMember as any, 2026, 11);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer as any);
    const names = book.worksheets.map(w => w.name);
    assert.equal(names.length, members.length);                                   // nobody is left out
    assert.equal(new Set(names.map(n => n.toLowerCase())).size, names.length);    // all unique
    assert.ok(names.every(n => n.length >= 1 && n.length <= 31 && !/[*?:\\/\[\]]/.test(n)));
    assert.deepEqual(names.slice(0, 3), ['Abdulaziz', 'Abdulaziz (2)', 'ABDULAZIZ (3)']);
});

test('the close button shows only when everyone is confirmed and the month is still open', async () => {
    const { payrollStatusView } = await import('../views/report.views');
    const base = { branchId: 'b1', branch: 'Istanbul kebab', month: 11, year: 2026, lines: ['✅ Ulugbek'] };
    const labels = (d: object) => payrollStatusView('en', { ...base, ...d } as any).keyboard.inline_keyboard.flat().map(b => b.text);
    assert.ok(labels({ done: 5, total: 5, closed: false }).includes('🔒 Close the month and send the report'));
    assert.ok(!labels({ done: 4, total: 5, closed: false }).includes('🔒 Close the month and send the report'));   // someone is missing
    assert.ok(!labels({ done: 5, total: 5, closed: true }).includes('🔒 Close the month and send the report'));    // already closed
    assert.ok(labels({ done: 5, total: 5, closed: true }).includes('🔓 Reopen month'));
});
