import { nowInSeoul } from './time';

// The papers every employee keeps in the bot (not bosses or admins): the ID card (both sides), the work permit
// and the health check-up, each with the date it is valid until.
export const DOC_KINDS = ['ID_CARD', 'WORK_PERMIT', 'HEALTH'] as const;
export type DocKind = typeof DOC_KINDS[number];

export function isDocKind(value: string): value is DocKind {
    return (DOC_KINDS as readonly string[]).includes(value);
}

// what is asked for, in order: the ID card has two sides, the others one file
export const DOC_PARTS: Record<DocKind, readonly ('front' | 'back' | 'file')[]> = {
    ID_CARD: ['front', 'back'],
    WORK_PERMIT: ['file'],
    HEALTH: ['file'],
};

// reminders go out this many days before the end date, and on the day itself (0)
export const REMIND_DAYS = [30, 7, 0] as const;

const DAY_MS = 86_400_000;

// today in Seoul, as midnight in the "Seoul wall-clock labeled as UTC" convention every day in the bot uses
export function seoulToday(now: Date = nowInSeoul()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

// "31.12.2027", "31/12/2027", "31-12-2027", "2027-12-31"; a 2-digit year is 20xx. null when it is not a real date.
export function parseDocDate(text: string): Date | null {
    const t = text.trim();
    let d: number, m: number, y: number;
    let match = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(t);
    if (match) {
        [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    } else {
        match = /^(\d{1,2})[-./](\d{1,2})[-./](\d{2}|\d{4})$/.exec(t);
        if (!match) return null;
        [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
        if (y < 100) y += 2000;
    }
    const date = new Date(Date.UTC(y, m - 1, d));
    // 31.02 would roll over to March: refuse it instead
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return date;
}

// a new end date must not have passed already, and no paper is valid for more than 30 years
export function docDateProblem(date: Date, today: Date = seoulToday()): 'past' | 'tooFar' | null {
    if (date.getTime() < today.getTime()) return 'past';
    if (date.getUTCFullYear() > today.getUTCFullYear() + 30) return 'tooFar';
    return null;
}

export function daysLeft(expiresAt: Date, today: Date = seoulToday()): number {
    return Math.round((new Date(expiresAt).getTime() - today.getTime()) / DAY_MS);
}

export type DocState = 'missing' | 'valid' | 'soon' | 'expired';

// "soon" = the 30-day reminders have started
export function docState(expiresAt: Date | undefined, today: Date = seoulToday()): DocState {
    if (!expiresAt) return 'missing';
    const left = daysLeft(expiresAt, today);
    if (left < 0) return 'expired';
    return left <= REMIND_DAYS[0] ? 'soon' : 'valid';
}

// Which reminder is due now: 30, 7 or 0 (the day itself or later), or null when none.
// `sent` is the last one already sent for this end date, so each one goes out once and a late start
// (say the date was entered 5 days before the end) sends only the latest one, not all of them at once.
export function dueReminder(expiresAt: Date, sent: number | undefined, today: Date = seoulToday()): number | null {
    const left = daysLeft(expiresAt, today);
    const due = REMIND_DAYS.find(d => left <= d && (d === 0 || left > nextLower(d)));
    if (due === undefined) return null;
    if (sent !== undefined && sent <= due) return null;
    return due;
}

function nextLower(d: number): number {
    const i = REMIND_DAYS.indexOf(d as typeof REMIND_DAYS[number]);
    return REMIND_DAYS[i + 1] ?? -Infinity;
}

const pad = (n: number) => String(n).padStart(2, '0');
export function docDateText(date: Date): string {
    const d = new Date(date);
    return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

// what may be uploaded: a photo, or a file that is a picture or a PDF
export const MAX_DOC_BYTES = 10_000_000;
const EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf',
};
export function docExtension(mime: string | undefined): string | null {
    return (mime && EXTENSIONS[mime.toLowerCase()]) || null;
}
