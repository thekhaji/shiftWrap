import dotenv from 'dotenv';
dotenv.config();
import mongoose from 'mongoose';
import {Bot, Context, session, SessionFlavor} from 'grammy'
import { memberController } from './controllers/member.controller';
import { attendanceController } from './controllers/attendance.controller';
import { navigationController } from './controllers/navigation.controller';
import { branchController } from './controllers/branch.controller';
import { reportController } from './controllers/report.controller';
import { EditableMemberField } from './libs/types/member';
import { debugController } from './controllers/debug.controller';
import { orderController } from './controllers/order.controller';
import { productController } from './controllers/product.controller';
import { ProductCategory } from './libs/enums/product.enum';
import { CleaningPlace } from './libs/enums/cleaning.enum';
import { Lang, DEFAULT_LANG, t } from './libs/i18n';
import MemberService from './models/Member.service';
import { languageController } from './controllers/language.controller';
import { startMenuSync } from './libs/utils/menuSync';
import { registrationController } from './controllers/registration.controller';
import { submissionController } from './controllers/submission.controller';
import { ShiftPlan } from './libs/utils/reportEdit';
import { autoRetry } from '@grammyjs/auto-retry';
import { adminTelegramIds, assertConfig } from './libs/utils/config';
import { mongoSessionStorage } from './libs/utils/mongoSession';
import { startCheckoutReminders } from './libs/utils/reminders';
import { payrollController } from './controllers/payroll.controller';
import { groupController } from './controllers/group.controller';
import { cleaningController } from './controllers/cleaning.controller';
import ExpressService from './models/Express.service';
import ProductImageService from './models/ProductImage.service';
import { startPayrollRetries } from './controllers/submission.controller';
import { startVegetableDispatch, startVegetableReminders } from './controllers/order.controller';
import { guestController } from './controllers/guest.controller';
import { broadcastController } from './controllers/broadcast.controller';
import { cleaningStatusController } from './controllers/cleaningStatus.controller';
import { vegDriverController } from './controllers/vegdriver.controller';
import { expressController, startExpressConfirmations, startExpressReminders } from './controllers/express.controller';
import { advanceController, startAdvanceReminders } from './controllers/advance.controller';
import { expressSubmitController, startExpressSubmitReminders } from './controllers/expressSubmit.controller';
import { QtyChange } from './libs/utils/expressSubmit';
import { taskController, startTaskSummaries } from './controllers/task.controller';
import { kioskController } from './controllers/kiosk.controller';
import { startKioskServer } from './kiosk/server';
import { startPhotoCleanup } from './kiosk/cleanup';
import { documentController, startDocumentReminders } from './controllers/document.controller';
import { DocFile } from './schema/EmployeeDocument.model';
import { DocKind } from './libs/utils/documents';

export interface SessionData {
    awaitingAction?: "checkin" | "checkout" | "register_branch_name" | "register_branch_location" | "edit_member_field";
    awaitingSince?: number;
    pendingBranchName?: string;
    editingMemberTelegramId?: number;
    editingField?: EditableMemberField;
    addProduct?: {
        step: 'name' | 'category' | 'driver' | 'photo' | 'link' | 'note';
        driverName?: string;
        name?: string;
        category?: ProductCategory;
        imageFileId?: string;
        orderLink?: string;
        orderNote?: string;
    };
    broadcast?: { audience: 'EMPLOYEES' | 'MANAGERS'; kind?: 'CLEANING' | 'SUPPLIERS' | 'CUSTOM'; step: 'kind' | 'suppliers' | 'text' | 'confirm'; text?: string; suppliers?: string[] };   // admin writing a message to employees or managers
    guestFlow?: { step: 'name' | 'access' | 'products' | 'confirm'; name?: string; supplierIds: string[]; productIds: string[]; page: number };   // admin creating a guest restaurant
    guestRename?: { branchId: string };   // admin renaming one
    editProduct?: { productId: string; field: 'name' | 'link' | 'note' | 'photo' | 'driver'; cardMessageId?: number };   // admin editing one storage product
    cleaning?: {
        place: CleaningPlace;
        albumId?: string;                                   // media_group_id of the album being collected
        photos?: { messageId: number; fileId: string }[];   // album photos so far (needs 2: before, after)
    };
    lastCleaningAlbumId?: string;  // saved album; its leftover photos are ignored
    bossInvite?: string;           // valid invite token, carried from /start until the phone is shared
    submitReport?: { branchId: string; year: number; month: number; plan?: ShiftPlan; forMemberId?: string };  // report being checked before submit
    expressProduct?: { branchId: string; step: 'name' | 'price'; name?: string; productId?: string };   // admin adding / repricing an Express product
    expressOrder?: { supplierId: string; qty: Record<string, number>; date?: string };                   // an Express order being put together
    lang?: Lang;                   // chosen before registration finishes
    orderQty?: { productId: string; where: 'c' | 'r'; messageId: number; promptId?: number };   // typing the quantity of a storage product
    basketMessageIds?: number[];   // message ids of the catalog, so they can be deleted later
    expressSubmit?: { branchId: string; year: number; month: number; changes?: QtyChange[] };   // main manager checking the month's Express deliveries
    advance?: {                    // an advance being requested, or a proof / amount / reason being typed for one
        step: 'employee' | 'boss' | 'amount' | 'reason' | 'confirm' | 'sendProof' | 'rejectReason' | 'payAmount' | 'payProof' | 'payRejectReason';
        memberId?: string;
        bossId?: string;
        amount?: number;
        reason?: string;
        advanceId?: string;
        repaymentId?: string;
    };
    docUpload?: {                  // an ID card / work permit / health check-up being sent: its files so far, then the end date
        kind: DocKind;
        step: 'front' | 'back' | 'file' | 'date';
        files: DocFile[];
    };
    tasks?: {                      // a checklist task being added, a task being given, or a comment / photo about work done
        step: 'title' | 'giveText' | 'doneProof' | 'selfProof' | 'prioTitle' | 'prioDay' | 'prioPick';
        picks?: string[];          // checklist tasks picked for a day
        title?: string;
        memberId?: string;
        extraId?: string;
        branchId?: string;
    };
}

export type MyContext = Context & SessionFlavor<SessionData> & { lang: Lang };

async function main() {
    await mongoose.connect(process.env.MONGO_URL as string);
    console.log("MongoDB connected successfully");

    const bot = new Bot<MyContext>(process.env.BOT_TOKEN as string);
    bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 })); // Telegram flood limits
    bot.use(session({ initial: (): SessionData => ({}), storage: mongoSessionStorage<SessionData>() }));
    const memberService = new MemberService();
    // every handler reads ctx.lang: the member's saved language, or the one picked while registering
    bot.use(async (ctx, next) => {
        const member = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        ctx.lang = member?.language ?? ctx.session.lang ?? DEFAULT_LANG;
        await next();
    });

    // one failing handler must not take the whole bot down
    bot.catch(async ({ ctx, error }) => {
        console.error(`Error while handling update ${ctx.update.update_id}:`, error);
        if (ctx.callbackQuery) await ctx.answerCallbackQuery().catch(() => {});
        if (ctx.chat?.type === 'private') await ctx.reply(t(ctx.lang ?? DEFAULT_LANG, 'common.error')).catch(() => {});
        const errorChat = process.env.ERROR_CHAT_ID;
        if (errorChat) await bot.api.sendMessage(errorChat, `⚠️ Bot error: ${String(error).slice(0, 500)}`).catch(() => {});
    });

    groupController(bot);
    registrationController(bot); // first: blocks unconfirmed employees from everything else
    navigationController(bot);
    languageController(bot); // first: its middleware resets pending prompts on menu taps
    advanceController(bot);  // early: a proof can be a photo or a file, which other flows would otherwise take
    taskController(bot);     // early too: a photo of work done must not reach the cleaning flow
    documentController(bot); // early as well: a photo of an ID card belongs to no other flow
    memberController(bot);
    attendanceController(bot);
    kioskController(bot);
    branchController(bot);
    reportController(bot);
    if (process.env.DEBUG_UPDATES === 'true') debugController(bot); // logs every chat id: off in production
    orderController(bot);
    productController(bot);
    cleaningController(bot);
    expressSubmitController(bot);
    submissionController(bot);
    payrollController(bot);
    expressController(bot);
    guestController(bot);
    vegDriverController(bot);
    cleaningStatusController(bot);
    broadcastController(bot);

    await memberService.ensureAdmins(adminTelegramIds());
    startMenuSync(bot);
    startCheckoutReminders(bot);
    await new ExpressService().migrateSuppliers();   // one supplier per branch became a list
    startExpressConfirmations(bot);
    startExpressReminders(bot);
    startVegetableReminders(bot);
    startVegetableDispatch(bot);
    startPayrollRetries(bot);
    startAdvanceReminders(bot);
    startExpressSubmitReminders(bot);
    startTaskSummaries(bot);
    startDocumentReminders(bot);                    // ID card, work permit, health check-up: 30 / 7 days before and on the day
    const kioskServer = startKioskServer(bot.api);   // the branch tablet page
    startPhotoCleanup();                            // tablet photos are kept for 3 months
    new ProductImageService().backfill(bot.api).catch((err) => console.error('product image backfill failed:', err));   // photos added before they were kept in the database

    // let a deploy or restart finish the update in progress
    const shutdown = async (signal: string) => {
        console.log(`${signal} received, shutting down`);
        kioskServer.close();
        await bot.stop();
        await mongoose.disconnect();
        process.exit(0);
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));

    await bot.start({ onStart: (me) => console.log(`Bot @${me.username} is running`) });
}

process.on('unhandledRejection', (reason) => console.error("Unhandled rejection:", reason));
process.on('uncaughtException', (err) => {
    console.error("Uncaught exception:", err);
    process.exit(1); // the process manager restarts it in a clean state
});

assertConfig();
main().catch((err) => {
    console.error("Startup failed:", err);
    process.exit(1);
});
