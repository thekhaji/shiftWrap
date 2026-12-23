const REQUIRED = ['MONGO_URL', 'BOT_TOKEN'] as const;

// stop at startup with a clear message instead of failing later inside a handler
export function assertConfig(): void {
    const missing = REQUIRED.filter(key => !process.env[key]);
    if (missing.length > 0) {
        console.error(`Missing environment variables: ${missing.join(', ')}. See .env.example.`);
        process.exit(1);
    }
}

// ADMIN_TELEGRAM_IDS=123456789,987654321 : these accounts are always admins
export function adminTelegramIds(): number[] {
    return (process.env.ADMIN_TELEGRAM_IDS ?? '')
        .split(',')
        .map(id => Number(id.trim()))
        .filter(id => Number.isInteger(id) && id > 0);
}

// UPLOADS_DIR=/var/www/shiftwrap/uploads : where product photos are stored on the server
// (keep it outside the code folder so a deploy never wipes it)
export function uploadsDir(): string {
    return process.env.UPLOADS_DIR || `${process.cwd()}/uploads`;
}

// KIOSK_URL=https://srv123456.hstgr.cloud : the public HTTPS address of the branch tablet page (no trailing slash).
// Unset: managers can't get a tablet link yet.
export function kioskUrl(): string | null {
    const url = (process.env.KIOSK_URL ?? '').trim().replace(/\/+$/, '');
    return /^https:\/\/[^/\s]+/.test(url) ? url : null;
}

// KIOSK_PORT=3000 : the port the tablet page listens on; a reverse proxy (Caddy) puts HTTPS in front of it
export function kioskPort(): number {
    const port = Number(process.env.KIOSK_PORT);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000;
}

// REPORT_CUTOFF_DAY=25 : from this day of the month on, reports are for the month in progress
// (employees submit at month end); before it, for the month that just ended (late submitters)
export function reportCutoffDay(): number {
    const day = Number(process.env.REPORT_CUTOFF_DAY);
    return Number.isInteger(day) && day >= 2 && day <= 28 ? day : 25;
}

// CHECKIN_RADIUS_METERS=40 : how close to a branch an employee must be to check in or out
export function checkInRadiusMeters(): number {
    const meters = Number(process.env.CHECKIN_RADIUS_METERS);
    return Number.isFinite(meters) && meters >= 1 && meters <= 500 ? meters : 40;
}
