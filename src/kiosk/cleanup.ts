import KioskService from '../models/Kiosk.service';

const kioskService = new KioskService();
const EVERY_MS = 6 * 60 * 60 * 1000;

// check-in photos are kept for 3 months: checked at startup and every 6 hours (deleting twice is harmless)
export function startPhotoCleanup(): void {
    async function run() {
        try {
            const cleaned = await kioskService.deleteOldPhotos();
            if (cleaned > 0) console.log(`deleted the check-in photos of ${cleaned} shifts older than 3 months`);
        } catch (err) {
            console.error('check-in photo clean-up failed:', err);
        }
    }
    run();
    setInterval(run, EVERY_MS).unref();
}
