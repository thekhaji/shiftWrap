import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import ReportService from '../models/Report.service';
import { buildPlan, readEditedReport } from '../libs/utils/reportEdit';

const memberId = new Types.ObjectId();
const branchId = new Types.ObjectId();
const member: any = { _id: memberId, name: 'Aziza', hourlyRate: 10000 };
const meta = `shiftwrap:${memberId}:${branchId}:2026:9`;

// seconds on purpose: the sheet only shows minutes, and an untouched row must still count as unchanged
const at = (day: number, h: number, m: number) => new Date(Date.UTC(2026, 8, day, h, m, 17, 123));
const shifts: any[] = [
    { _id: new Types.ObjectId(), checkIn: at(1, 9, 0), checkOut: at(1, 17, 20) },  // paid to 17:00
    { _id: new Types.ObjectId(), checkIn: at(2, 9, 0), checkOut: at(2, 13, 0) },
    { _id: new Types.ObjectId(), checkIn: at(2, 14, 0), checkOut: at(2, 18, 0) },   // second shift on the same day
    { _id: new Types.ObjectId(), checkIn: at(3, 22, 0), checkOut: at(4, 2, 0) },    // night shift
    { _id: new Types.ObjectId(), checkIn: at(5, 9, 0) },                            // forgot to check out
    { _id: new Types.ObjectId(), checkIn: at(10, 8, 47), checkOut: at(10, 19, 4) }, // shows 09:00-19:00, really 08:47/19:04
];

async function download() {
    return new ReportService().generateSubmissionFile(member, shifts, branchId.toString(), 2026, 9);
}

async function edit(buffer: Buffer, change: (rowOfDay: (day: number, nth?: number) => ExcelJS.Row) => void) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);
    const sheet = workbook.worksheets[0];
    change((day, nth = 0) => {
        const found: ExcelJS.Row[] = [];
        sheet.eachRow(row => { if (row.getCell(1).value === day && typeof row.getCell(2).value === 'string') found.push(row); });
        return found[nth];
    });
    return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function plan(buffer: Buffer) {
    const parsed = await readEditedReport(buffer, meta);
    assert.ok('rows' in parsed);
    return buildPlan(parsed.rows, shifts, 2026, 9, 10000);
}

test('an untouched file changes nothing', async () => {
    const result = await plan(await download());
    assert.ok('plan' in result);
    assert.equal(result.plan.changeCount, 0);
    assert.equal(result.plan.minutesBefore, 1800);   // 8 + 4 + 4 + 4 + 10 rounded hours
    assert.equal(result.plan.minutesAfter, 1800);
});

test('edits, deletions, fixed check-outs and new days are detected', async () => {
    const edited = await edit(await download(), row => {
        row(1).getCell(4).value = 18 / 24;                                    // 17:00 -> 18:00
        row(2, 1).getCell(3).value = null; row(2, 1).getCell(4).value = null; // delete the second shift of day 2
        row(5).getCell(4).value = '17:00';                                    // fix the missing check-out, typed as text
        row(6).getCell(3).value = 8 / 24; row(6).getCell(4).value = 12.5 / 24; // add a day
    });
    const result = await plan(edited);
    assert.ok('plan' in result);
    assert.equal(result.plan.updates.length, 2);
    assert.equal(result.plan.creates.length, 1);
    assert.equal(result.plan.deletes.length, 1);
    // 12:30 typed for the new day is paid as 13:00, like a real check-out at 12:30
    assert.equal(result.plan.minutesAfter, 540 + 240 + 240 + 480 + 300 + 600);
});

test('a night shift keeps its next-day check-out', async () => {
    const edited = await edit(await download(), row => { row(3).getCell(3).value = 21 / 24; });
    const result = await plan(edited);
    assert.ok('plan' in result);
    assert.equal(result.plan.updates[0].checkOut?.toISOString(), at(4, 2, 0).toISOString().replace(':17.123', ':00.000'));
});

test('a start without an end is rejected', async () => {
    const edited = await edit(await download(), row => { row(7).getCell(3).value = 9 / 24; });
    const result = await plan(edited);
    assert.ok('errors' in result);
    assert.equal(result.errors[0].key, 'sub.err.noCheckout');
});

test('overlapping shifts are rejected', async () => {
    const edited = await edit(await download(), row => { row(2).getCell(4).value = 15 / 24; }); // 09:00-15:00 vs 14:00-18:00
    const result = await plan(edited);
    assert.ok('errors' in result);
    assert.equal(result.errors[0].key, 'sub.err.overlap');
});

test('a shift longer than 20 hours is rejected', async () => {
    const edited = await edit(await download(), row => { row(1).getCell(3).value = 8 / 24; row(1).getCell(4).value = 7.5 / 24; });
    const result = await plan(edited);
    assert.ok('errors' in result);
    assert.equal(result.errors[0].key, 'sub.err.tooLong');
});

test('text that is not a time is rejected', async () => {
    const edited = await edit(await download(), row => { row(1).getCell(4).value = 'later'; });
    const result = await plan(edited);
    assert.ok('errors' in result);
    assert.equal(result.errors[0].key, 'sub.err.badTime');
});

test('a file for another employee, branch or month is refused', async () => {
    const result = await readEditedReport(await download(), `shiftwrap:${new Types.ObjectId()}:${branchId}:2026:9`);
    assert.deepEqual(result, { error: 'wrongFile' });
});

test('something that is not a spreadsheet is unreadable', async () => {
    assert.deepEqual(await readEditedReport(Buffer.from('not a spreadsheet'), meta), { error: 'unreadable' });
});

test('new shifts need an hourly rate', async () => {
    const edited = await edit(await download(), row => { row(6).getCell(3).value = 8 / 24; row(6).getCell(4).value = 12 / 24; });
    const parsed = await readEditedReport(edited, meta);
    assert.ok('rows' in parsed);
    const result = buildPlan(parsed.rows, shifts, 2026, 9, undefined);
    assert.ok('errors' in result);
    assert.equal(result.errors[0].key, 'sub.err.noRate');
});

test('the file shows rounded times and the real ones next to them', async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await download()) as any);
    const sheet = workbook.worksheets[0];
    let day10: ExcelJS.Row | undefined;
    sheet.eachRow(row => { if (row.getCell(1).value === 10 && row.getCell(6).value) day10 = row; });
    assert.ok(day10);
    // a time cell comes back as a date on 1899-12-30, or as a day fraction
    const minutes = (v: ExcelJS.CellValue) => v instanceof Date ? v.getUTCHours() * 60 + v.getUTCMinutes() : Math.round(Number(v) * 1440);
    assert.equal(minutes(day10!.getCell(3).value), 9 * 60);    // From 09:00
    assert.equal(minutes(day10!.getCell(4).value), 19 * 60);   // To 19:00
    assert.equal(day10!.getCell(6).value, '08:47/19:04');
    assert.equal(sheet.getRow(3).getCell(6).value, 'Real time');
});

test('a time typed within the same hour is not a change', async () => {
    const edited = await edit(await download(), row => { row(10).getCell(3).value = '09:10'; });
    const result = await plan(edited);
    assert.ok('plan' in result);
    assert.equal(result.plan.changeCount, 0);
});

test('a file downloaded before the Real time column still reads', async () => {
    // the old layout: no Real time column, the ids in column F
    const edited = await edit(await download(), () => {});
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(edited as any);
    const sheet = workbook.worksheets[0];
    sheet.eachRow(row => { row.getCell(6).value = row.getCell(7).value; row.getCell(7).value = null; });
    const parsed = await readEditedReport(Buffer.from(await workbook.xlsx.writeBuffer()), meta);
    assert.ok('rows' in parsed);
    const result = buildPlan(parsed.rows, shifts, 2026, 9, 10000);
    assert.ok('plan' in result);
    assert.equal(result.plan.changeCount, 0);
});
