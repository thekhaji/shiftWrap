import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import { formatHours, shiftMinutes } from '../libs/utils/time';
import ReportService from '../models/Report.service';

// a shift as the database stores it: Seoul wall-clock time in UTC fields, with seconds
const at = (day: number, h: number, m: number, s = 0) => new Date(Date.UTC(2026, 10, day, h, m, s));

test('a shift is measured between whole-minute times, like the From and To columns', () => {
    // 19:07:10 -> 06:58:50 the next day prints as 19:07 -> 06:58, which is 11:51, not 11:52
    assert.equal(shiftMinutes(at(14, 19, 7, 10), at(15, 6, 58, 50)), 11 * 60 + 51);
    // 19:11:55 -> 02:55:05 prints as 19:11 -> 02:55, which is 7:44, not 7:43
    assert.equal(shiftMinutes(at(19, 19, 11, 55), at(20, 2, 55, 5)), 7 * 60 + 44);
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
    assert.equal(minutes, 93 * 60 + 57);   // 93:57, as the rows add up (11:51 and 7:44 replace 11:52 and 7:43)

    // the report an employee or manager downloads: the total is text, so no viewer can wrap it at 24 hours
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await new ReportService().generateReportFile(member, shifts as any, 2026, 11)) as any);
    const cells = new Map<string, unknown>();
    book.worksheets[0].eachRow(row => cells.set(String(row.getCell(1).value), row.getCell(5).value));
    assert.equal(cells.get('Total Worked Hours'), '93:57');
    assert.equal(cells.get('Total wage'), Math.round((minutes / 60) * 10400));   // 977080

    // the file to fill in keeps a live total
    const editable = new ExcelJS.Workbook();
    await editable.xlsx.load((await new ReportService().generateSubmissionFile(member, shifts as any, new Types.ObjectId().toString(), 2026, 11)) as any);
    let formula: unknown;
    editable.worksheets[0].eachRow(row => { if (row.getCell(1).value === 'Total Worked Hours') formula = (row.getCell(5).value as any)?.formula; });
    assert.match(String(formula), /^SUM\(E\d+:E\d+\)$/);
});

test('the manager submitting for an employee gets texts in every language', async () => {
    const { t } = await import('../libs/i18n');
    for (const lang of ['uz', 'tr', 'en', 'ko'] as const) {
        assert.ok(t(lang, 'sub.captionFor', { name: 'Jiho', month: 'Nov', year: 2026, branch: 'Seoul 1' }).includes('Jiho'), lang);
        assert.ok(t(lang, 'sub.submittedFor', { name: 'Jiho', hours: '93:57' }).includes('93:57'), lang);
        assert.ok(t(lang, 'sub.forEmployee', { month: 'Nov', year: 2026, hours: '93:57' }).includes('93:57'), lang);
    }
});
