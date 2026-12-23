import http from 'node:http';
import { Api } from 'grammy';
import KioskService, { isJpeg, MAX_PHOTO_BYTES } from '../models/Kiosk.service';
import AttendanceService from '../models/Attendance.service';
import Errors from '../libs/Errors';
import { Member } from '../libs/types/member';
import { DEFAULT_LANG, errorText, isLang, Lang, LANGUAGE_NAMES, LANGUAGES, t, TranslationKey } from '../libs/i18n';
import { uz } from '../libs/i18n/uz';
import { kioskPort } from '../libs/utils/config';
import { kioskGonePage, kioskPage } from './page';
import { sendShiftTasks } from '../controllers/task.controller';

const kioskService = new KioskService();
const attendanceService = new AttendanceService();

const MAX_BODY_BYTES = Math.ceil(MAX_PHOTO_BYTES * 4 / 3) + 10_000;   // a base64 photo and a little JSON
const MAX_WRONG = 5;                    // wrong codes on one tablet ...
const WRONG_WINDOW_MS = 60_000;         // ... within a minute lock it for the rest of that minute

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const langOf = (m: Member): Lang => (isLang(m.language) ? m.language : DEFAULT_LANG);

// ---- wrong-code limit, per tablet link ----
// Only links of real branches get here, and a link is forgotten once its minute is over.
const wrong = new Map<string, { count: number; until: number }>();
function wrongOf(token: string, now: number) {
    const w = wrong.get(token);
    if (w && w.until <= now) { wrong.delete(token); return undefined; }
    return w;
}
export function lockedOut(token: string, now = Date.now()): boolean {
    const w = wrongOf(token, now);
    return !!w && w.count >= MAX_WRONG;
}
export function noteWrongCode(token: string, now = Date.now()): void {
    const w = wrongOf(token, now);
    if (w) w.count++;
    else wrong.set(token, { count: 1, until: now + WRONG_WINDOW_MS });
}
export const trackedTablets = () => wrong.size;   // for tests

// the kiosk.* texts of every language, for the page
function pageTexts(): Record<string, Record<string, string>> {
    const keys = (Object.keys(uz) as TranslationKey[]).filter(k => k.startsWith('kiosk.'));
    return Object.fromEntries(LANGUAGES.map(l => [l, Object.fromEntries(keys.map(k => [k, t(l, k)]))]));
}

const SECURITY_HEADERS = {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',            // the link is a secret
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob: mediastream:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function send(res: http.ServerResponse, status: number, type: string, body: string) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': `${type}; charset=utf-8` });
    res.end(body);
}
const json = (res: http.ServerResponse, status: number, data: object) => send(res, status, 'application/json', JSON.stringify(data));

function readBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) { reject(new Error('too large')); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad json')); }
        });
        req.on('error', reject);
    });
}

// the person behind a code, or an answer already sent
async function personOf(res: http.ServerResponse, token: string, code: unknown): Promise<Member | null> {
    if (lockedOut(token)) { json(res, 429, { error: 'tooMany' }); return null; }
    const member = typeof code === 'string' ? await kioskService.memberByCode(code) : null;
    if (!member) {
        noteWrongCode(token);
        json(res, lockedOut(token) ? 429 : 404, { error: lockedOut(token) ? 'tooMany' : 'wrongCode' });
        return null;
    }
    return member;
}

export function startKioskServer(api: Api): http.Server {
    const texts = pageTexts();
    const langs = LANGUAGES.map(code => ({ code, name: LANGUAGE_NAMES[code] }));

    const server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url ?? '/', 'http://kiosk');
            if (url.pathname === '/health') return send(res, 200, 'text/plain', 'ok');

            const match = /^\/k\/([a-f0-9]{32})(\/(who|punch))?$/.exec(url.pathname);
            if (!match) return send(res, 404, 'text/plain', 'Not found');
            const [, token, , action] = match;
            const branch = await kioskService.branchByToken(token);

            // the page itself
            if (!action) {
                if (req.method !== 'GET') return send(res, 405, 'text/plain', 'Method not allowed');
                if (!branch) return send(res, 404, 'text/html', kioskGonePage(t(DEFAULT_LANG, 'kiosk.notFound')));
                return send(res, 200, 'text/html', kioskPage({ branch: branch.name, base: `/k/${token}`, texts, langs }));
            }

            if (req.method !== 'POST') return json(res, 405, { error: 'method' });
            if (!branch) return json(res, 410, { error: 'notFound' });
            const body = await readBody(req).catch(() => null);
            if (!body) return json(res, 400, { error: 'bad' });

            const member = await personOf(res, token, body.code);
            if (!member) return;
            const open = await attendanceService.currentShift(member._id);

            // who is this, and are they at work?
            if (action === 'who') {
                return json(res, 200, { name: member.name, open: !!open, since: open ? clock(new Date(open.checkIn)) : null });
            }

            // check in or out with the photo
            const wanted = body.action;
            if (wanted !== 'in' && wanted !== 'out') return json(res, 400, { error: 'bad' });
            if ((wanted === 'in') === !!open) return json(res, 409, { error: 'changed' });   // checked in / out elsewhere meanwhile
            const photo = typeof body.photo === 'string' ? Buffer.from(body.photo, 'base64') : null;
            if (!photo || photo.length > MAX_PHOTO_BYTES || !isJpeg(photo)) return json(res, 400, { error: 'bad' });

            const reference = await kioskService.savePhoto(member._id, wanted, photo);
            let shift;
            try {
                shift = wanted === 'in'
                    ? await attendanceService.checkInMember(member, branch._id, reference)
                    : await attendanceService.checkOutMember(member._id, reference);
            } catch (err) {
                await kioskService.removePhoto(reference);
                // in the language chosen on the tablet
                if (err instanceof Errors) return json(res, 400, { message: errorText(isLang(body.lang) ? body.lang : langOf(member), err.message) });
                throw err;
            }
            const at = new Date(wanted === 'in' ? shift.checkIn : shift.checkOut!);
            json(res, 200, { name: member.name, action: wanted, time: clock(at) });

            // the same messages as a phone check-in: the time, then today's tasks
            const lang = langOf(member);
            await api.sendMessage(member.telegramId, t(lang, wanted === 'in' ? 'ki.tabletIn' : 'ki.tabletOut', { branch: branch.name, time: clock(at) }))
                .catch((err) => console.error(`tablet message to ${member.telegramId} failed: ${err.description ?? err.message}`));
            await sendShiftTasks(api, member, shift, wanted);
        } catch (err) {
            console.error('kiosk request failed:', err);
            if (!res.headersSent) json(res, 500, { error: 'error' });
        }
    });

    const port = kioskPort();
    server.listen(port, () => console.log(`Branch tablet page listening on port ${port}`));
    server.on('error', (err) => console.error('branch tablet server error:', err));
    return server;
}
