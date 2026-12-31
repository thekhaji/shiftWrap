import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import ReportService from '../models/Report.service';
import { buildPlan, judgeReportFile, matchRowsToShifts, readEditedReport } from '../libs/utils/reportEdit';

const memberId = new Types.ObjectId();
const branchId = new Types.ObjectId();
const member: any = { _id: memberId, name: 'Aziza', hourlyRate: 10000 };
const fileMeta = { memberId: memberId.toString(), branchId: branchId.toString(), year: 2026, month: 9 };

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
    const parsed = await readEditedReport(buffer);
    assert.ok('rows' in parsed);
    assert.deepEqual(parsed.meta, fileMeta);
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

test('an empty day shows "-" and counts as empty, and a filled-in day counts its hours by itself', async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await download()) as any);
    let day6: ExcelJS.Row | undefined;
    workbook.worksheets[0].eachRow(row => { if (row.getCell(1).value === 6 && typeof row.getCell(2).value === 'string') day6 = row; });
    assert.equal(day6!.getCell(3).value, '-');
    assert.equal(day6!.getCell(4).value, '-');
    assert.equal((day6!.getCell(5).value as any).result ?? 0, 0);   // 0, shown blank (ExcelJS reads a saved 0 back as no result)
    assert.match((day6!.getCell(5).value as any).formula, /HOUR\(D\d+\)/);
    // untouched, the "-" rows add nothing
    const result = await plan(await edit(await download(), () => {}));
    assert.ok('plan' in result);
    assert.equal(result.plan.changeCount, 0);
    // "-" typed over a shift's times deletes it, like clearing both cells
    const cleared = await plan(await edit(await download(), row => { row(1).getCell(3).value = '-'; row(1).getCell(4).value = '—'; }));
    assert.ok('plan' in cleared);
    assert.equal(cleared.plan.deletes.length, 1);
});

test('the report from «📊 Report» (no hidden ids) can be sent back too: rows are matched to the shifts by day', async () => {
    const readOnly = await new ReportService().generateReportFile(member, shifts, 2026, 9);
    const parsed = await readEditedReport(readOnly);
    assert.ok('rows' in parsed);
    assert.equal(parsed.meta, null);
    assert.equal(parsed.name, 'Aziza');
    assert.ok(parsed.rows.every(r => r.date.startsWith('2026-09-')));
    // unchanged: nothing to change, even the shift without a check-out ("⚠️ No check-out")
    const same = buildPlan(matchRowsToShifts(parsed.rows, shifts), shifts, 2026, 9, 10000);
    assert.ok('plan' in same, JSON.stringify(same));
    assert.equal(same.plan.changeCount, 0);

    // edited: day 1 ends at 18:00 and the second shift of day 2 starts at 15:00
    const edited = await edit(readOnly, row => { row(1).getCell(4).value = '18:00'; row(2, 1).getCell(3).value = '15:00'; });
    const p2 = await readEditedReport(edited);
    assert.ok('rows' in p2);
    const changed = buildPlan(matchRowsToShifts(p2.rows, shifts), shifts, 2026, 9, 10000);
    assert.ok('plan' in changed, JSON.stringify(changed));
    assert.deepEqual(changed.plan.updates.map(u => u.id).sort(), [shifts[0]._id.toString(), shifts[2]._id.toString()].sort());
});

test('a date some app turned into a real date still reads', async () => {
    const edited = await edit(await download(), row => { row(1).getCell(2).value = new Date(Date.UTC(2026, 8, 1)); });
    const parsed = await readEditedReport(edited);
    assert.ok('rows' in parsed);
    assert.equal(parsed.rows.find(r => r.day === 1)?.date, '2026-09-01');
});

test('the file says itself whose report it is', async () => {
    const parsed = await readEditedReport(await download());
    assert.ok('meta' in parsed);
    assert.deepEqual(parsed.meta, fileMeta);
});

test('a spreadsheet the bot did not make is not a report file', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('x').getCell('A1').value = 'hello';
    assert.deepEqual(await readEditedReport(Buffer.from(await workbook.xlsx.writeBuffer())), { error: 'wrongFile' });
});

test('something that is not a spreadsheet is unreadable', async () => {
    assert.deepEqual(await readEditedReport(Buffer.from('not a spreadsheet')), { error: 'unreadable' });
});

test('a sent-back file is judged by its own id, not by the last file the bot gave out', () => {
    const me = memberId.toString();
    const other = new Types.ObjectId().toString();
    const open = [{ year: 2026, month: 9 }];
    // their own file is accepted even after they tapped another button in between
    assert.equal(judgeReportFile(fileMeta, { memberId: me }, open), 'self');
    // another employee's file is refused, unless their manager is submitting it for them
    assert.equal(judgeReportFile(fileMeta, { memberId: other }, open), 'otherPerson');
    assert.equal(judgeReportFile(fileMeta, { memberId: other, forMemberId: me }, open), 'onBehalf');
    // a month that is no longer open is refused
    assert.equal(judgeReportFile(fileMeta, { memberId: me }, [{ year: 2026, month: 10 }]), 'oldMonth');
});

test('new shifts need an hourly rate', async () => {
    const edited = await edit(await download(), row => { row(6).getCell(3).value = 8 / 24; row(6).getCell(4).value = 12 / 24; });
    const parsed = await readEditedReport(edited);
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
    // plain text, so no viewer shows a date with it
    assert.equal(day10!.getCell(3).value, '09:00');   // From, 08:47 rounded
    assert.equal(day10!.getCell(4).value, '19:00');   // To, 19:04 rounded
    assert.equal((day10!.getCell(5).value as any).result, 10);   // hours worked that day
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
    const parsed = await readEditedReport(Buffer.from(await workbook.xlsx.writeBuffer()));
    assert.ok('rows' in parsed);
    assert.deepEqual(parsed.meta, fileMeta);
    const result = buildPlan(parsed.rows, shifts, 2026, 9, 10000);
    assert.ok('plan' in result);
    assert.equal(result.plan.changeCount, 0);
});
