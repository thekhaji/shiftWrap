# ShiftWrap

A Telegram bot for a multi-branch company: attendance (check in / out by location), weekly cleaning reports,
product ordering with the group topics, monthly reports and payroll.

## Roles

| Role | How they get it | Can do |
| --- | --- | --- |
| Employee | registers, then the branch manager confirms | check in / out, own reports, cleaning, submit the monthly report |
| Manager | assigned by a boss or admin (only one per branch) | everything an employee can, plus confirm employees, approve reports, order, cleaning review, edit employee pay details, branch report, payroll, payroll status |
| Assistant | assigned by a boss or admin (any number per branch, next to the manager) | the manager's day-to-day work: confirm employees, order, cleaning review, change phone numbers. **No pay access:** no rate / bank details, branch report, payroll, payroll status or approving report edits |
| Boss | one-time invite link from an admin | branch reports and payroll for all branches, reopen a month |
| Admin | `ADMIN_TELEGRAM_IDS` | branches, managers and assistants, groups, employees of any branch (edit details, move to another branch), product catalog, boss invites |

## Setup

```bash
npm install
cp .env.example .env     # fill in BOT_TOKEN, MONGO_URL, ADMIN_TELEGRAM_IDS
npm run start:dev        # development, restarts on changes
npm test                 # tests; the first run downloads a throwaway MongoDB (~80 MB) for the database tests
```

Production: `npm run build`, then `npm run start:prod` under a process manager (pm2, systemd, Docker).
The `Dockerfile` does the same. MongoDB must be a **replica set** (Atlas is): the menu refresh uses a change stream.

Use a separate bot token and a separate database for development and production.

## Scripts

| Command | |
| --- | --- |
| `npm run refresh-menus` | sends everyone the newest menu keyboard; run after a release that adds buttons |
| `npm run migrate-products` | one-off, only for databases from before the shared product catalog |

## How things work

- **Registration:** language, phone, then "which branch were you invited to?". The branch's managers confirm (bosses and
  admins if the branch has none). Until confirmed an employee can only use `/start`.
- **Monthly report:** at the end of the month (from the 25th on, see `REPORT_CUTOFF_DAY`) the employee downloads this month's Excel; before the 25th it is last month's, for anyone who is late. The employee may edit the From / To times and send it back.
  Every report waits for a manager's approval, edited or not: an unchanged one comes to them as the report file, edits are applied only once approved.
  When every employee of a branch is approved the month is closed and the bosses get the payroll report.
  If someone never submits, the main manager, a boss or an admin presses **Submit for {name}** in **Payroll status**:
  their recorded hours are submitted as they are (not possible while a shift has no check-out) and the employee is told.
  A manager, boss or admin can reopen a closed month from **Payroll status**.
- **Removing someone:** in **Edit employee details**, the admin (anyone at a branch, managers too) or the branch's main manager
  (its employees and assistants) taps **🗑 Remove employee** and confirms. They can no longer use the bot, their tablet code stops,
  and their shifts, reports and documents stay as history. If they worked that month, the manager submits their report with
  **Submit for {name}** in **Payroll status**. They can join again with /start: choose the branch, wait to be confirmed.
- **Documents:** everyone who works for us (employees, managers, assistants, drivers; not bosses, admins or guest owners) adds
  in **🪪 My documents** their ID card (front and back), work permit and health check-up, each a photo or PDF with the date it is valid until.
  The files are kept on the server in `uploads/documents/`; a new upload replaces and deletes the old one.
  Bosses and admins see everyone's in **🪪 Employee documents**, the main manager the people of their branch (assistants don't).
  30 days and 7 days before a document ends, and on the day, the employee and the branch's main manager are reminded
  (bosses and admins for drivers or a branch without one), once each, between 09:00 and 21:00 Seoul time.
- **Manager and assistant:** a manager without a role (created before assistants existed) counts as the main manager.
  Report approvals go to the main manager only; with none, to the bosses and admins.
- **Order groups:** assigning an order group creates its three topics (new, ordered, received) in the group.
  The bot must be a group admin with the "Manage topics" right.
- **Sessions** are stored in MongoDB, so restarts don't lose half-finished flows.

## Express branches

One branch can be **Taksim Express** and one **Troy Express** (admin: Branch settings > branch > Express). Other branches can be
given access to order from one of them. Express products and their prices are kept per Express branch (Express > Express products).

1. A manager or assistant of a branch with access taps **Express order**, sets quantities with ➕/➖, picks the day the products are needed and submits.
2. The Express branch's manager and assistants get the order (and find unsent ones under **Requests**) and tap **Tag employee**.
3. The tagged employee taps **Send full order**, or changes the quantities and taps **Sent**.
4. The next day from 09:00 (Seoul) the ordering branch is asked whether the sent quantities arrived. **Yes** confirms them; **No** lets
   them set what they really received. The Express branch is told about any difference.
5. Bosses and admins tap **Express report**, choose the Express branch, the ordering branch (or all) and the month, and get an Excel receipt.
   It counts only confirmed orders, at the price each product had when it was ordered.

## Branch tablet

Each branch can check in on a tablet instead of the phone (`src/kiosk/`, `kiosk.controller.ts`).

1. The main manager, a boss or an admin opens **🖥 Branch tablet** and taps **Set up the tablet**. The branch gets a secret link
   (`KIOSK_URL/k/<token>`) and everyone working there gets their own 4-digit code in the bot. **New link** stops the old one.
2. On the tablet the employee types the code, sees their name with **Check in** or **Check out** (only the one that fits can be
   pressed) and **Cancel**, then takes a photo with the front camera. The shift is recorded at the server's Seoul time, and the
   bot sends the person the time and today's tasks, as after a phone check-in.
3. The branch where someone checks in decides: at a branch with a tablet everyone checks in on it, its own people and visitors
   from other branches alike (a code works on every branch's tablet), and the bot's phone check-in answers with their code.
   A manager or assistant can allow the **phone for everyone** at the branch until midnight (tablet broken, Wi-Fi down), or stop
   it early, and give someone a **New code**.
4. Photos are stored in `UPLOADS_DIR/attendance/YYYY-MM/`. Managers and assistants see their branch's, bosses and admins
   every branch's, under **📸 Check-in photos**.

Five wrong codes within a minute lock that tablet for the rest of the minute. Only the page at `/k/<token>` and `/health` are served.

## Time handling (read before touching dates)

Shift times are stored as **Seoul wall-clock time labeled as UTC**: a check-in at 09:00 in Seoul is saved as
`09:00Z`. This keeps reports simple (a day is just a UTC day) but it means:

- When **writing** a shift time use `nowInSeoul()` from `src/libs/utils/time.ts`.
- When **reading** always use the `getUTC*` methods and `toLocaleString(..., { timeZone: 'UTC' })`.
  Never use local-time getters; they would apply the offset a second time.
- Month boundaries come from `monthRange()` / `previousMonthSeoul()` in `src/libs/utils/date.ts`.
- Do not compare these dates with a real `Date.now()`; use `nowInSeoul()`.

## Configuration

| Variable | |
| --- | --- |
| `BOT_TOKEN`, `MONGO_URL` | required |
| `ADMIN_TELEGRAM_IDS` | comma separated Telegram ids that are always admins |
| `ERROR_CHAT_ID` | Telegram chat that receives error alerts |
| `REPORT_CUTOFF_DAY` | optional, default 25: from this day on reports are for the current month, before it for the month that just ended |
| `UPLOADS_DIR` | folder on the server where product photos are stored (default `./uploads`); in Docker mount a volume on `/app/uploads` so deploys keep it |
| `CHECKIN_RADIUS_METERS` | optional, default 40: how close to a branch (in meters) an employee must be to check in or out |
| `KIOSK_URL` | public HTTPS address of the branch tablet page, e.g. `https://srv123456.hstgr.cloud`; without it managers can't get a tablet link |
| `KIOSK_PORT` | optional, default 3000: the port the tablet page listens on, behind an HTTPS reverse proxy (the camera only works over HTTPS) |
| `DEBUG_UPDATES` | `true` logs every chat id (debugging only) |
