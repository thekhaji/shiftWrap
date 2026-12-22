// Branch checklist rules that do not need the database.
// Times follow the bot's convention: Seoul wall-clock stored as if it were UTC (see nowInSeoul).

export const MAX_TASKS = 30;          // fixed checklist items per branch (each one is a button)
export const MAX_TITLE = 80;
export const MAX_NOTE = 500;
export const SHIFT_HOURS = 20;        // an open shift older than this is a forgotten check-out
export const AFTER_CHECKOUT_HOURS = 3; // ticks are still accepted this long after check-out
export const SUMMARY_DELAY_HOURS = 1; // a check-out summary nobody finished is sent after this

const HOUR = 60 * 60 * 1000;

export interface ShiftLike {
    checkIn: Date;
    checkOut?: Date | null;
}

// The day a shift's work counts for: the Seoul calendar day it started on,
// so a night shift that ends after midnight still ticks the day it began.
export function shiftDay(checkIn: Date): Date {
    const d = new Date(checkIn);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

// Is this shift one its member can still tick tasks for? While it is open, and for a while after check-out.
export function canTickDuring(shift: ShiftLike | null | undefined, now: Date): boolean {
    if (!shift) return false;
    const started = new Date(shift.checkIn).getTime();
    if (shift.checkOut === undefined) return now.getTime() - started < SHIFT_HOURS * HOUR;
    if (shift.checkOut === null) return false;   // forgotten check-out, closed by the bot
    return now.getTime() - new Date(shift.checkOut).getTime() < AFTER_CHECKOUT_HOURS * HOUR;
}

export const dayLabel = (day: Date) => new Date(day).toISOString().slice(0, 10);

export function clockOf(at: Date): string {
    const d = new Date(at);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

// a task name as typed: one line, trimmed; null when empty or too long
export function cleanTitle(text: string | undefined): string | null {
    const title = (text ?? '').replace(/\s+/g, ' ').trim();
    return title && title.length <= MAX_TITLE ? title : null;
}

// a button label must stay short
export const shortLabel = (text: string, max = 40) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const PRIORITY_DAYS_AHEAD = 13;   // today plus the next 13 days can be picked

export const addDays = (day: Date, n: number) => new Date(new Date(day).getTime() + n * 24 * HOUR);
