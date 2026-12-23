const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;

// Returns a Date whose UTC components equal the current Seoul wall-clock time.
// Used only when WRITING checkIn/checkOut, so the DB stores Seoul time directly
// (not a true UTC instant). Every read site must use UTC-based getters/options
// to avoid double-applying the offset.
export function nowInSeoul(): Date {
    return new Date(Date.now() + SEOUL_OFFSET_MS);
}

// Shift times are paid to the nearest whole hour: up to :29 goes down, from :30 up (8:47 -> 9:00, 9:12 -> 9:00, 9:30 -> 10:00).
// Seconds are dropped first. The real times stay in the database and are printed next to the rounded ones.
export function roundToHour(t: Date | string | number): Date {
    const minute = Math.floor(new Date(t).getTime() / 60000);
    return new Date(Math.floor((minute + 30) / 60) * 3600000);
}

// How long a shift lasted, in whole minutes, between the rounded check-in and check-out: exactly what the
// From and To columns show, so the hours on a report always add up with what is printed.
// Payroll, reports and submissions all use this one rule.
export function shiftMinutes(checkIn: Date | string | number, checkOut: Date | string | number): number {
    return Math.round((roundToHour(checkOut).getTime() - roundToHour(checkIn).getTime()) / 60000);
}

// 5637 minutes -> "93:57". Hours never wrap at 24, so a month's total reads correctly.
export function formatHours(minutes: number): string {
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

// a real instant as Seoul wall-clock "HH:MM"
export function seoulClock(at: Date | string | number): string {
    const d = new Date(new Date(at).getTime() + SEOUL_OFFSET_MS);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

// The vegetable driver goes to the market at midnight and delivers in the morning. Vegetables can be ordered from 12:00
// until 00:00 (the whole minute 00:00 still counts), always for the next morning; from 00:01 the window is closed until noon.
export const VEG_ORDER_OPENS_HOUR = 12;
export const VEG_REMINDER = { hour: 22, minute: 30 };   // managers are reminded from 22:30 if nothing was ordered yet

const isMidnightMinute = (now: Date) => now.getUTCHours() === 0 && now.getUTCMinutes() === 0;

export function vegetableOrdersOpen(now: Date = nowInSeoul()): boolean {
    return now.getUTCHours() >= VEG_ORDER_OPENS_HOUR || isMidnightMinute(now);
}

// the morning (a Seoul calendar day, stored as midnight UTC like every day in the bot) an order placed now is delivered on:
// tomorrow's, except at 00:00 itself, the last minute of the window that opened at noon the day before
export function vegetableDeliveryDate(now: Date = nowInSeoul()): Date {
    const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(isMidnightMinute(now) ? base : base + 86_400_000);
}

// from 22:30 until midnight: the time to remind a branch that has not ordered
export function inVegetableReminderWindow(now: Date = nowInSeoul()): boolean {
    const h = now.getUTCHours();
    return h === VEG_REMINDER.hour ? now.getUTCMinutes() >= VEG_REMINDER.minute : h > VEG_REMINDER.hour;
}

// the real instant at which today (Seoul calendar day) began
export function startOfSeoulDay(): Date {
    const d = nowInSeoul();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - SEOUL_OFFSET_MS);
}
