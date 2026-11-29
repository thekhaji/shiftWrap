const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;

// Returns a Date whose UTC components equal the current Seoul wall-clock time.
// Used only when WRITING checkIn/checkOut, so the DB stores Seoul time directly
// (not a true UTC instant). Every read site must use UTC-based getters/options
// to avoid double-applying the offset.
export function nowInSeoul(): Date {
    return new Date(Date.now() + SEOUL_OFFSET_MS);
}

// How long a shift lasted, in whole minutes. Both times are taken at the whole minute (seconds dropped),
// exactly as the From and To columns show them, so the hours on a report always add up with what is printed.
// Payroll, reports and submissions all use this one rule.
export function shiftMinutes(checkIn: Date | string | number, checkOut: Date | string | number): number {
    const minute = (t: Date | string | number) => Math.floor(new Date(t).getTime() / 60000);
    return minute(checkOut) - minute(checkIn);
}

// 5637 minutes -> "93:57". Hours never wrap at 24, so a month's total reads correctly.
export function formatHours(minutes: number): string {
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}
