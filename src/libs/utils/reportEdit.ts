import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import { roundToHour, shiftMinutes } from './time';

const MAX_SHIFT_MINUTES = 20 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PlanErrorKey =
    | 'sub.err.noCheckout' | 'sub.err.noCheckin' | 'sub.err.badTime' | 'sub.err.tooLong'
    | 'sub.err.overlap' | 'sub.err.stale' | 'sub.err.noRate';

export interface PlanError { key: PlanErrorKey; row: number }

export interface ShiftPlan {
    updates: { id: string; checkIn: Date; checkOut?: Date }[];   // no checkOut = only the check-in changes
    creates: { checkIn: Date; checkOut: Date }[];
    deletes: string[];
    changeLines: string[];       // human readable, one per change
    changeCount: number;
    minutesBefore: number;
    minutesAfter: number;
}

export interface ExistingShift { _id: Types.ObjectId; checkIn: Date; checkOut?: Date | null }

export interface ParsedRow {
    row: number;                 // spreadsheet row, for error messages
    day: number;
    date: string;                // yyyy-mm-dd, as printed in the Days column
    shiftId?: string;
    from: number | null | 'bad'; // minutes after midnight, empty, or unreadable
    to: number | null | 'bad';
}

// what the file to fill in shows in a From / To cell with no time; typing "-" there clears a time too
export const EMPTY_TIME = '-';
const EMPTY_TEXTS = new Set(['', '-', '–', '—']);

// "09:30" out of whatever the spreadsheet app saved: a day fraction, a date-time, text or a formula result
function parseTime(value: ExcelJS.CellValue): number | null | 'bad' {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return value.getUTCHours() * 60 + value.getUTCMinutes();
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value < 0) return 'bad';
        return Math.round((value - Math.floor(value)) * 1440) % 1440;
    }
    if (typeof value === 'string') {
        const text = value.trim();
        if (EMPTY_TEXTS.has(text) || text.startsWith('⚠')) return null;   // "⚠️ No check-out" in the report to read
        const m = /^(\d{1,2})[:.](\d{2})\s*(am|pm)?$/i.exec(text);
        if (!m) return 'bad';
        let hours = Number(m[1]);
        const minutes = Number(m[2]);
        if (m[3]) {
            if (hours < 1 || hours > 12) return 'bad';
            hours = (hours % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
        }
        return hours < 24 && minutes < 60 ? hours * 60 + minutes : 'bad';
    }
    if (typeof value === 'object') {
        if ('result' in value) return parseTime((value as { result?: ExcelJS.CellValue }).result as ExcelJS.CellValue);
        if ('richText' in value) return parseTime(value.richText.map(r => r.text).join(''));
    }
    return 'bad';
}

function cellText(value: ExcelJS.CellValue): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && !(value instanceof Date)) {
        if ('richText' in value) return value.richText.map(r => r.text).join('');
        if ('result' in value) return String((value as { result?: unknown }).result ?? '');
    }
    return String(value);
}

// what the hidden id in row 1 says: whose file it is, for which branch and month
export interface ReportMeta { memberId: string; branchId: string; year: number; month: number }

export function reportMetaText(m: ReportMeta): string {
    return `shiftwrap:${m.memberId}:${m.branchId}:${m.year}:${m.month}`;
}

function parseMeta(text: string): ReportMeta | null {
    const m = /^shiftwrap:([0-9a-f]{24}):([0-9a-f]{24}):(\d{4}):(\d{1,2})$/.exec(text.trim());
    return m ? { memberId: m[1], branchId: m[2], year: Number(m[3]), month: Number(m[4]) } : null;
}

// Whose report a sent-back file is, judged by the file itself rather than by the last file the bot handed out
// (tapping Submit report again, picking another branch or any menu button changes that, and the right file was refused):
// the sender's own report, or the one their manager is submitting for them, for a month that can still be submitted.
export function judgeReportFile(
    meta: ReportMeta,
    sender: { memberId: string; forMemberId?: string },
    openMonths: { year: number; month: number }[]
): 'self' | 'onBehalf' | 'otherPerson' | 'oldMonth' {
    const own = meta.memberId === sender.memberId;
    if (!own && meta.memberId !== sender.forMemberId) return 'otherPerson';
    if (!openMonths.some(m => m.year === meta.year && m.month === meta.month)) return 'oldMonth';
    return own ? 'self' : 'onBehalf';
}

// Reads a report file the bot made. Normally the file says itself whose report it is (the hidden id, `meta`) and which
// shift each row is. A report without it (the one to look at from «📊 Report», or an app that dropped the hidden column)
// still reads when it has the report's layout: `meta` is then null and the caller decides whose it is.
export async function readEditedReport(
    buffer: Buffer
): Promise<{ meta: ReportMeta | null; name: string; rows: ParsedRow[] } | { error: 'unreadable' | 'wrongFile' }> {
    const workbook = new ExcelJS.Workbook();
    try {
        await workbook.xlsx.load(buffer as any);
    } catch {
        return { error: 'unreadable' };
    }
    const sheet = workbook.worksheets[0];
    if (!sheet) return { error: 'unreadable' };
    // the id sits in column G; files downloaded before the Real time column was added keep it in column F
    const inG = parseMeta(cellText(sheet.getCell('G1').value));
    const inF = inG ? null : parseMeta(cellText(sheet.getCell('F1').value));
    const meta = inG ?? inF;
    const idColumn = inG ? 7 : inF ? 6 : 0;

    let looksLikeReport = false;
    const rows: ParsedRow[] = [];
    sheet.eachRow((row, rowNumber) => {
        if (cellText(row.getCell(1).value).trim() === 'Number of days' && cellText(row.getCell(3).value).trim() === 'From') looksLikeReport = true;
        const day = Number(cellText(row.getCell(1).value));
        const date = dateCell(row.getCell(2).value);
        // day rows only; the title and summary rows don't have a number + a yyyy-mm-dd date
        if (!Number.isInteger(day) || day < 1 || day > 31 || !date) return;
        rows.push({
            row: rowNumber,
            day,
            date,
            shiftId: idColumn ? cellText(row.getCell(idColumn).value) || undefined : undefined,
            from: parseTime(row.getCell(3).value),
            to: parseTime(row.getCell(4).value),
        });
    });
    if (!meta && !(looksLikeReport && rows.length > 0)) return { error: 'wrongFile' };
    return { meta, name: cellText(sheet.getCell('B1').value).trim(), rows };
}

// "2026-12-01" as text, or as a date some apps turn it into
function dateCell(value: ExcelJS.CellValue): string | null {
    if (value instanceof Date) return dateText(value);
    // a date without its format comes back as Excel's day number (1970-01-01 is 25569)
    if (typeof value === 'number' && value > 40000 && value < 80000) return dateText(new Date(Math.round((value - 25569) * 86_400_000)));
    const text = cellText(value).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

// A report without the hidden ids: each row is matched to the person's shift on that day, in order
// (the first row of a day = the first shift that day). Rows beyond the shifts of a day are days filled in.
export function matchRowsToShifts(rows: ParsedRow[], shifts: ExistingShift[]): ParsedRow[] {
    const byDay = new Map<string, ExistingShift[]>();
    for (const s of [...shifts].sort((a, b) => new Date(a.checkIn).getTime() - new Date(b.checkIn).getTime())) {
        const key = dateText(new Date(s.checkIn));
        byDay.set(key, [...(byDay.get(key) ?? []), s]);
    }
    const used = new Map<string, number>();
    return rows.map(r => {
        if (r.shiftId) return r;
        const n = used.get(r.date) ?? 0;
        const shift = byDay.get(r.date)?.[n];
        used.set(r.date, n + 1);
        return shift ? { ...r, shiftId: shift._id.toString() } : r;
    });
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const dateText = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
// the file shows times rounded to the hour, so a time counts as changed only when its rounded hour changes:
// 09:12 in the database and 09:00 in the file are the same, and so are 09:00 and 09:10 typed by the employee
const minuteOf = (d: Date) => Math.floor(roundToHour(d).getTime() / 60000);

// Compares the edited rows with what is in the database and says exactly what would change.
// No rows = "submit as it is". Shifts missing from the file are left alone; clear both times to delete one.
export function buildPlan(
    rows: ParsedRow[],
    shifts: ExistingShift[],
    year: number,
    month: number,
    hourlyRate?: number
): { plan: ShiftPlan } | { errors: PlanError[] } {
    const errors: PlanError[] = [];
    const byId = new Map(shifts.map(s => [s._id.toString(), s]));
    const handled = new Set<string>();
    const plan: ShiftPlan = { updates: [], creates: [], deletes: [], changeLines: [], changeCount: 0, minutesBefore: 0, minutesAfter: 0 };
    const result: { start: Date; end?: Date; row: number }[] = [];

    for (const s of shifts) {
        if (s.checkOut) plan.minutesBefore += shiftMinutes(s.checkIn, s.checkOut);
    }

    // start/end of an edited row; the end rolls over to the next day for night shifts
    const span = (day: number, from: number, to: number) => {
        const base = Date.UTC(year, month - 1, day);
        const start = new Date(base + from * 60000);
        const end = new Date(base + to * 60000 + (to <= from ? DAY_MS : 0));
        const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
        return { start, end, valid: minutes > 0 && minutes <= MAX_SHIFT_MINUTES };
    };

    for (const r of rows) {
        if (r.from === 'bad' || r.to === 'bad') { errors.push({ key: 'sub.err.badTime', row: r.row }); continue; }
        const existing = r.shiftId ? byId.get(r.shiftId) : undefined;
        if (r.shiftId && (!existing || handled.has(r.shiftId))) { errors.push({ key: 'sub.err.stale', row: r.row }); continue; }

        if (existing) {
            handled.add(r.shiftId!);
            const oldIn = new Date(existing.checkIn);
            const oldOut = existing.checkOut ? new Date(existing.checkOut) : undefined;
            const oldText = `${clock(roundToHour(oldIn))}–${oldOut ? clock(roundToHour(oldOut)) : '…'}`;
            const day = dateText(oldIn);

            if (r.from === null && r.to === null) {
                plan.deletes.push(r.shiftId!);
                plan.changeLines.push(`${day}  − ${oldText}`);
                continue;
            }
            if (r.from === null) { errors.push({ key: 'sub.err.noCheckin', row: r.row }); continue; }

            if (r.to === null) {
                if (oldOut) { errors.push({ key: 'sub.err.noCheckout', row: r.row }); continue; }
                // the shift never had a check-out: only its start can be corrected
                const start = new Date(Date.UTC(year, month - 1, r.day) + r.from * 60000);
                if (minuteOf(start) !== minuteOf(oldIn)) {
                    plan.updates.push({ id: r.shiftId!, checkIn: start });
                    plan.changeLines.push(`${day}  ${oldText} → ${clock(start)}–…`);
                }
                result.push({ start: minuteOf(start) !== minuteOf(oldIn) ? start : oldIn, row: r.row });
                continue;
            }

            const { start, end, valid } = span(r.day, r.from, r.to);
            if (!valid) { errors.push({ key: 'sub.err.tooLong', row: r.row }); continue; }
            const unchanged = minuteOf(start) === minuteOf(oldIn) && !!oldOut && minuteOf(end) === minuteOf(oldOut);
            if (!unchanged) {
                plan.updates.push({ id: r.shiftId!, checkIn: start, checkOut: end });
                plan.changeLines.push(`${day}  ${oldText} → ${clock(start)}–${clock(end)}`);
            }
            result.push(unchanged ? { start: oldIn, end: oldOut, row: r.row } : { start, end, row: r.row });
            continue;
        }

        // a row without an id: a day the employee filled in
        if (r.from === null && r.to === null) continue;
        if (r.from === null) { errors.push({ key: 'sub.err.noCheckin', row: r.row }); continue; }
        if (r.to === null) { errors.push({ key: 'sub.err.noCheckout', row: r.row }); continue; }
        const { start, end, valid } = span(r.day, r.from, r.to);
        if (!valid) { errors.push({ key: 'sub.err.tooLong', row: r.row }); continue; }
        if (!hourlyRate) { errors.push({ key: 'sub.err.noRate', row: r.row }); continue; }
        plan.creates.push({ checkIn: start, checkOut: end });
        plan.changeLines.push(`${dateText(start)}  + ${clock(start)}–${clock(end)}`);
        result.push({ start, end, row: r.row });
    }

    // shifts the file did not mention stay as they are
    for (const s of shifts) {
        if (!handled.has(s._id.toString())) {
            result.push({ start: new Date(s.checkIn), end: s.checkOut ? new Date(s.checkOut) : undefined, row: 0 });
        }
    }

    result.sort((a, b) => a.start.getTime() - b.start.getTime());
    for (let i = 1; i < result.length; i++) {
        const prev = result[i - 1];
        if (prev.end && result[i].start < prev.end) {
            errors.push({ key: 'sub.err.overlap', row: result[i].row || prev.row });
        }
    }
    if (errors.length > 0) return { errors };

    plan.minutesAfter = result.reduce((sum, r) => sum + (r.end ? shiftMinutes(r.start, r.end) : 0), 0);
    plan.changeCount = plan.updates.length + plan.creates.length + plan.deletes.length;
    return { plan };
}
