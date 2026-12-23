import ExcelJS from 'exceljs';
import { ExpressOrder } from '../types/express';
import { MAX_QTY, withQty } from './expressMath';

// All dates here use the "Seoul wall-clock labeled as UTC" convention of nowInSeoul() and receivedAt.

export const SUBMIT_LAST_DAY = 10;          // the main manager submits a month from the 1st to the 10th of the next month,
                                            // once it is over, so no delivery can be added to it after the submission
export const REMIND_FROM_DAY = 5;           // not submitted by the 5th: reminded once a day until the 10th

export function previousMonthOf(now: Date): { year: number; month: number } {
    const m = now.getUTCMonth();   // 0-based = last month's 1-based number
    return m === 0 ? { year: now.getUTCFullYear() - 1, month: 12 } : { year: now.getUTCFullYear(), month: m };
}

export function currentMonthOf(now: Date): { year: number; month: number } {
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

// The month the main manager can submit right now: from the 1st to the 10th the month that just ended, otherwise none.
export function expressSubmitMonth(now: Date): { year: number; month: number } | null {
    return now.getUTCDate() <= SUBMIT_LAST_DAY ? previousMonthOf(now) : null;
}

export function isReminderDay(now: Date): boolean {
    const day = now.getUTCDate();
    return day >= REMIND_FROM_DAY && day <= SUBMIT_LAST_DAY;
}

export function dayKey(now: Date): string {
    return now.toISOString().slice(0, 10);
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateText = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export const submitMeta = (branchId: string, year: number, month: number) => `shiftwrap-express:${branchId}:${year}:${month}`;

const COL = { date: 1, express: 2, product: 3, price: 4, qty: 5, total: 6, orderId: 7, productId: 8 };

// The branch's month of Express deliveries, one row per product of each received order (also the ones received as 0,
// so a wrong 0 can be fixed). Only the quantity column is meant to be changed; hidden columns say which order and product.
export async function buildExpressSubmitFile(opts: {
    branch: string; branchId: string; year: number; month: number; orders: ExpressOrder[]; supplierNames: Map<string, string>;
}): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Express');
    const bold = { bold: true };
    sheet.addRow(['Branch:', opts.branch]).font = bold;
    sheet.addRow(['Month:', `${opts.year}-${pad(opts.month)}`]).font = bold;
    sheet.addRow(['Fix only the "Received" column if a number is wrong, then send the file back.']);
    const header = sheet.addRow(['Date received', 'Express', 'Product', 'Unit price', 'Received', 'Total']);
    header.font = bold;

    const first = sheet.rowCount + 1;
    for (const order of opts.orders) {
        for (const item of withQty(order.items, order.receivedItems)) {
            const r = sheet.rowCount + 1;
            const row = sheet.addRow([
                dateText(order.receivedAt!), opts.supplierNames.get(order.supplierBranchId.toString()) ?? '', item.name, item.price, item.qty,
                { formula: `D${r}*E${r}`, result: item.price * item.qty }, order._id.toString(), item.productId.toString(),
            ]);
            row.getCell(COL.price).numFmt = '#,##0';
            row.getCell(COL.total).numFmt = '#,##0';
            row.getCell(COL.qty).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
        }
    }
    const last = sheet.rowCount;
    sheet.addRow([]);
    const total = opts.orders.reduce((sum, o) => sum + withQty(o.items, o.receivedItems).reduce((s, i) => s + i.price * i.qty, 0), 0);
    const totalRow = sheet.addRow(['', '', '', '', 'Total', { formula: `SUM(F${first}:F${Math.max(first, last)})`, result: total }]);
    totalRow.font = bold;
    totalRow.getCell(COL.total).numFmt = '#,##0';

    sheet.getCell('H1').value = submitMeta(opts.branchId, opts.year, opts.month);
    sheet.getColumn(COL.orderId).hidden = true;
    sheet.getColumn(COL.productId).hidden = true;
    sheet.columns.forEach((c, i) => { c.width = [14, 16, 30, 12, 10, 14, 4, 4][i]; });
    return Buffer.from(await workbook.xlsx.writeBuffer());
}

export interface SubmitRow { row: number; orderId: string; productId: string; qty: number | 'bad' }

function cellText(value: ExcelJS.CellValue): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && !(value instanceof Date)) {
        if ('richText' in value) return value.richText.map(r => r.text).join('');
        if ('result' in value) return String((value as { result?: unknown }).result ?? '');
    }
    return String(value);
}

// empty = 0; anything but a whole number from 0 to MAX_QTY is 'bad'
function parseQty(value: ExcelJS.CellValue): number | 'bad' {
    const text = cellText(value).trim();
    if (text === '') return 0;
    if (!/^\d+$/.test(text)) return 'bad';
    const n = Number(text);
    return n <= MAX_QTY ? n : 'bad';
}

export async function readExpressSubmitFile(buffer: Buffer, expectedMeta: string): Promise<{ rows: SubmitRow[] } | { error: 'unreadable' | 'wrongFile' }> {
    const workbook = new ExcelJS.Workbook();
    try {
        await workbook.xlsx.load(buffer as any);
    } catch {
        return { error: 'unreadable' };
    }
    const sheet = workbook.worksheets[0];
    if (!sheet) return { error: 'unreadable' };
    if (cellText(sheet.getCell('H1').value) !== expectedMeta) return { error: 'wrongFile' };
    const rows: SubmitRow[] = [];
    sheet.eachRow((row, rowNumber) => {
        const orderId = cellText(row.getCell(COL.orderId).value).trim();
        const productId = cellText(row.getCell(COL.productId).value).trim();
        if (!/^[a-f0-9]{24}$/i.test(orderId) || !/^[a-f0-9]{24}$/i.test(productId)) return;
        rows.push({ row: rowNumber, orderId, productId, qty: parseQty(row.getCell(COL.qty).value) });
    });
    return { rows };
}

export interface QtyChange { orderId: string; productId: string; name: string; date: string; from: number; to: number }
export type SubmitErrorKey = 'xsub.err.badQty' | 'xsub.err.unknownRow' | 'xsub.err.duplicate';

// What the edited file changes compared with the orders as they are now. Rows deleted from the file change nothing.
export function buildReceivedChanges(rows: SubmitRow[], orders: ExpressOrder[]): { changes: QtyChange[] } | { errors: { key: SubmitErrorKey; row: number }[] } {
    const current = new Map<string, { order: ExpressOrder; name: string; qty: number }>();
    for (const order of orders) {
        for (const item of withQty(order.items, order.receivedItems)) {
            current.set(`${order._id}:${item.productId}`, { order, name: item.name, qty: item.qty });
        }
    }
    const errors: { key: SubmitErrorKey; row: number }[] = [];
    const seen = new Set<string>();
    const changes: QtyChange[] = [];
    for (const r of rows) {
        const key = `${r.orderId}:${r.productId}`;
        const now = current.get(key);
        if (!now) { errors.push({ key: 'xsub.err.unknownRow', row: r.row }); continue; }
        if (seen.has(key)) { errors.push({ key: 'xsub.err.duplicate', row: r.row }); continue; }
        seen.add(key);
        if (r.qty === 'bad') { errors.push({ key: 'xsub.err.badQty', row: r.row }); continue; }
        if (r.qty !== now.qty) {
            changes.push({ orderId: r.orderId, productId: r.productId, name: now.name, date: dateText(now.order.receivedAt!), from: now.qty, to: r.qty });
        }
    }
    return errors.length ? { errors } : { changes };
}

// A submission counts only if nothing was delivered after it. With submitting only after the month is over this
// can't happen any more; the check stays for submissions made before that rule.
export function submissionIsCurrent(submittedAt: Date | undefined, orders: { receivedAt?: Date }[]): boolean {
    if (!submittedAt) return false;
    return orders.every(o => !o.receivedAt || o.receivedAt.getTime() <= submittedAt.getTime());
}
