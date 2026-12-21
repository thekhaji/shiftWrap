import { Bot } from 'grammy';
import { Types } from 'mongoose';
import { MyContext } from '../server';
import MemberService from '../models/Member.service';
import BranchService from '../models/Branch.service';
import ProductService from '../models/Product.service';
import OrderService, { MAX_ORDER_QTY } from '../models/Order.service';
import { ProductCategory } from '../libs/enums/product.enum';
import { MemberStatus, MemberType } from '../libs/enums/member.enum';
import { DEFAULT_LANG, allLabels, allMenuLabels, t } from '../libs/i18n';
import { Order, OrderItem } from '../libs/types/order';
import { OrderStatus } from '../libs/enums/order.enum';
import { sendProductPhoto } from '../libs/utils/productPhoto';
import { inVegetableReminderWindow, nowInSeoul, vegetableDeliveryDate, vegetableOrdersOpen } from '../libs/utils/time';
import { dayLabel } from '../views/express.views';
import { hasManagerPermission, isAdmin, isAssistant, isBossOrAdmin, isManagerOf } from '../libs/utils/permission';
import { productCardView, orderCategoryView, orderControlView, orderMessageView, orderReviewView, storageMenuView, vegetableAlreadyView, vegetableOrderView } from '../views/index';

const memberService = new MemberService();
const branchService = new BranchService();
const productService = new ProductService();
const orderService = new OrderService();
const allMenuTexts = allMenuLabels();

export function orderController(bot: Bot<MyContext>) {

    // delete the catalog cards (and control message) from the chat
    async function clearBasket(ctx: MyContext) {
        const ids = ctx.session.basketMessageIds ?? [];
        ctx.session.basketMessageIds = undefined;
        if (!ctx.chat) return;
        for (const id of ids) {
            await ctx.api.deleteMessage(ctx.chat.id, id).catch(() => {});
        }
    }

    // 1. Open the storage menu
    bot.hears(allLabels('menu.storage'), async (ctx, next) => {
        if (!ctx.from) return;
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (member && isAdmin(member)) return next();   // the admin manages the catalog (product.controller)
        if (!member || !hasManagerPermission(member)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const view = storageMenuView(ctx.lang);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
    });

    // 2. Show the category list
    async function showCategories(ctx: MyContext, branchId: Types.ObjectId) {
        const products = await productService.getActiveProductsByBranch(branchId);
        if (products.length === 0) {
            await ctx.reply(t(ctx.lang, 'order.noProducts'));
            return;
        }
        const counts = new Map<ProductCategory, number>();
        let uncategorized = 0;
        for (const p of products) {
            if (p.category) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
            else uncategorized++;
        }

        await clearBasket(ctx); // reopening removes the old cards
        const view = orderCategoryView(ctx.lang, counts, uncategorized);
        const msg = await ctx.reply(view.text, { reply_markup: view.keyboard });
        ctx.session.basketMessageIds = [msg.message_id];
    }

    bot.callbackQuery(["order_start", "order_categories"], async (ctx) => {
        await ctx.answerCallbackQuery();
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member)) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        if (!member.branchId) {
            // boss/admin have no branch of their own
            await ctx.reply(t(ctx.lang, 'order.bossLater'));
            return;
        }
        await showCategories(ctx, member.branchId);
    });

    // 2b. A category was chosen: one photo card per product in it
    bot.callbackQuery(/^order_cat:/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.reply(t(ctx.lang, 'common.noPermission'));
            return;
        }
        const key = ctx.callbackQuery.data.split(':')[1];
        const isNone = key === 'NONE';
        const cat = key as ProductCategory;
        if (!isNone && !Object.values(ProductCategory).includes(cat)) return;

        // vegetables can only be ordered from 12:00 to midnight: say so before the manager picks any
        if (cat === ProductCategory.VEGETABLE && !vegetableOrdersOpen()) {
            await ctx.reply(t(ctx.lang, 'order.vegClosed'));
            return;
        }

        const all = await productService.getActiveProductsByBranch(member.branchId);
        const products = all.filter(p => isNone ? !p.category : p.category === cat);
        if (products.length === 0) {
            await showCategories(ctx, member.branchId);
            return;
        }

        await clearBasket(ctx); // removes the category menu
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        const selected = new Set(draft.items.map(i => i.productId.toString()));
        const quantities = new Map(draft.items.map(i => [i.productId.toString(), i.qty ?? 1]));

        const sentIds: number[] = [];
        for (const p of products) {
            const view = productCardView(ctx.lang, p, selected.has(p._id.toString()), quantities.get(p._id.toString()) ?? 1);
            let msg;
            try {
                msg = await sendProductPhoto(ctx.api, p, (photo) => ctx.replyWithPhoto(photo, {
                    caption: view.text,
                    reply_markup: view.keyboard,
                }));
            } catch {
                msg = await ctx.reply(view.text, { reply_markup: view.keyboard }); // no photo, or none that can be sent: text
            }
            sentIds.push(msg.message_id);
        }

        const control = orderControlView(ctx.lang);
        const controlMsg = await ctx.reply(`${isNone ? t(ctx.lang, 'order.uncategorized') : t(ctx.lang, `cat.${cat}`)}\n${control.text}`, { reply_markup: control.keyboard });
        sentIds.push(controlMsg.message_id);
        ctx.session.basketMessageIds = sentIds;
    });

    // 3. Toggle a product (redraws only the tapped card)
    bot.callbackQuery(/^order_toggle:/, async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const productId = ctx.callbackQuery.data.split(':')[1];
        const products = await productService.getActiveProductsByBranch(member.branchId);
        const product = products.find(p => p._id.toString() === productId); // must belong to THIS branch
        if (!product) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.productNotFound') });
            return;
        }
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        const updated = await orderService.toggleItem(draft._id, product);
        const item = updated.items.find(i => i.productId.toString() === productId);
        const view = productCardView(ctx.lang, product, !!item, item?.qty ?? 1);
        await ctx.editMessageReplyMarkup({ reply_markup: view.keyboard });
        await ctx.answerCallbackQuery();
    });

    // 3b. How many: ➖ / ➕ on a catalog card (c) or in the review (r)
    async function quantityActor(ctx: MyContext) {
        const member = ctx.from ? await memberService.getMemberByTelegramId(ctx.from.id) : null;
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return null;
        }
        return member;
    }

    // redraw whatever the quantity was changed on
    async function showQuantity(ctx: MyContext, member: { _id: Types.ObjectId; branchId?: Types.ObjectId }, draft: Order, productId: string, where: 'c' | 'r', messageId?: number) {
        const send = async (text: string | null, markup: any) => {
            const chatId = ctx.chat?.id;
            if (!chatId || !messageId) return;
            if (text === null) await ctx.api.editMessageReplyMarkup(chatId, messageId, { reply_markup: markup }).catch(() => {});
            else await ctx.api.editMessageText(chatId, messageId, text, { reply_markup: markup }).catch(() => {});
        };
        if (where === 'r') {
            const view = orderReviewView(ctx.lang, draft.items);
            await send(view.text, view.keyboard);
            return;
        }
        const product = (await productService.getActiveProductsByBranch(member.branchId!)).find(p => p._id.toString() === productId);
        const item = draft.items.find(i => i.productId.toString() === productId);
        if (!product) return;
        const view = productCardView(ctx.lang, product, !!item, item?.qty ?? 1);
        await send(null, view.keyboard);
    }

    bot.callbackQuery(/^order_q:/, async (ctx) => {
        const member = await quantityActor(ctx);
        if (!member) return;
        const [productId, direction, where] = ctx.callbackQuery.data.split(':')[1].split(',');
        if (!Types.ObjectId.isValid(productId) || (where !== 'c' && where !== 'r')) return ctx.answerCallbackQuery();
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId!);
        const updated = await orderService.adjustQty(draft._id, new Types.ObjectId(productId), direction === 'p' ? 1 : -1);
        await ctx.answerCallbackQuery();
        if (updated) await showQuantity(ctx, member, updated, productId, where, ctx.callbackQuery.message?.message_id);
    });

    // tap the number to type it, e.g. 25
    bot.callbackQuery(/^order_qe:/, async (ctx) => {
        const member = await quantityActor(ctx);
        if (!member) return;
        const [productId, where] = ctx.callbackQuery.data.split(':')[1].split(',');
        const messageId = ctx.callbackQuery.message?.message_id;
        if (!Types.ObjectId.isValid(productId) || (where !== 'c' && where !== 'r') || !messageId) return ctx.answerCallbackQuery();
        await ctx.answerCallbackQuery();
        const prompt = await ctx.reply(t(ctx.lang, 'order.qtyAsk'));
        ctx.session.orderQty = { productId, where, messageId, promptId: prompt.message_id };
    });

    bot.on('message:text', async (ctx, next) => {
        const pending = ctx.session.orderQty;
        if (!pending) return next();
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            ctx.session.orderQty = undefined;
            return next();
        }
        const text = ctx.message.text.trim();
        if (allMenuTexts.has(text)) {
            ctx.session.orderQty = undefined;
            return next();
        }
        const qty = Number(text);
        if (!Number.isInteger(qty) || qty < 1 || qty > MAX_ORDER_QTY) {
            await ctx.reply(t(ctx.lang, 'order.qtyBad', { max: MAX_ORDER_QTY }));
            return;
        }
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        const updated = await orderService.setQty(draft._id, new Types.ObjectId(pending.productId), qty);
        ctx.session.orderQty = undefined;
        // tidy up: the question and the typed number
        if (pending.promptId) await ctx.api.deleteMessage(ctx.chat.id, pending.promptId).catch(() => {});
        await ctx.deleteMessage().catch(() => {});
        if (updated) await showQuantity(ctx, member, updated, pending.productId, pending.where, pending.messageId);
    });

    // 4. "Send" opens the review: the chosen products, each removable, then Submit
    bot.callbackQuery('order_send', async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        if (draft.items.length === 0) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.selectOne'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
        await clearBasket(ctx); // the catalog cards would show stale selections
        const view = orderReviewView(ctx.lang, draft.items);
        const msg = await ctx.reply(view.text, { reply_markup: view.keyboard });
        ctx.session.basketMessageIds = [msg.message_id];
    });

    // 4a. Remove a product from the review
    bot.callbackQuery(/^order_rm:/, async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return;
        }
        const productId = ctx.callbackQuery.data.split(':')[1];
        let draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        // only remove: a double tap must not add the product back
        if (draft.items.some(i => i.productId.toString() === productId)) {
            const product = (await productService.getActiveProductsByBranch(member.branchId)).find(p => p._id.toString() === productId);
            if (product) draft = await orderService.toggleItem(draft._id, product);
        }
        await ctx.answerCallbackQuery();
        const view = orderReviewView(ctx.lang, draft.items);
        await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {});
    });

    // 4b. Submit: the products go to the group, the vegetables to the branch's vegetable driver
    async function prepareSubmit(ctx: MyContext) {
        const member = await memberService.getMemberByTelegramId(ctx.from!.id);
        if (!member || !hasManagerPermission(member) || !member.branchId) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.noPermissionShort') });
            return null;
        }
        const branch = await branchService.getBranchById(member.branchId);
        if (!branch) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.branchNotFound'), show_alert: true });
            return null;
        }
        const draft = await orderService.getOrCreateDraft(member._id, member.branchId);
        const basket = await productService.getProductsByIds(draft.items.map(i => i.productId));
        // vegetables go to the branch's vegetable driver, never to the group
        const vegIds = new Set(basket.filter(p => p.category === ProductCategory.VEGETABLE).map(p => p._id.toString()));
        if (vegIds.size > 0 && !vegetableOrdersOpen()) {
            // the basket was filled earlier: nothing is sent, the manager can remove the vegetables or wait until 12:00
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.vegClosed'), show_alert: true });
            return null;
        }
        const hasOthers = draft.items.some(i => !vegIds.has(i.productId.toString()));
        if (hasOthers && (!branch.orderGroupId || !branch.threadIds?.order)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.noGroup'), show_alert: true });
            return null;
        }
        const driver = vegIds.size > 0 && branch.vegetableDriverId ? await memberService.getMemberById(branch.vegetableDriverId) : null;
        if (vegIds.size > 0 && (!driver || driver.type !== MemberType.VEG_DRIVER || driver.status !== MemberStatus.ACTIVE)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.noVegDriver'), show_alert: true });
            return null;
        }
        // today's vegetable order, if this branch (the manager or an assistant) already sent one to this driver
        let existing: Order | null = null;
        if (vegIds.size > 0 && driver) {
            const today = await orderService.getVegetableOrder(branch._id, vegetableDeliveryDate());
            if (today?.driverId?.equals(driver._id)) existing = today;
        }
        return { member, branch, draft, vegIds, driver, existing };
    }

    type Prepared = NonNullable<Awaited<ReturnType<typeof prepareSubmit>>>;

    async function performSubmit(ctx: MyContext, p: Prepared) {
        const { member, branch, draft, vegIds, driver, existing } = p;
        const { orders, vegItems } = await orderService.submitDraft(draft._id, vegIds, !!existing);
        if (orders.length === 0 && vegItems.length === 0) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.selectOne'), show_alert: true });
            return;
        }

        // one group message per product. The vegetables are only stored here: the driver gets them at 00:01.
        const failed: Order[] = [];
        let vegPlaced = orders.some(o => o.vegetable);
        let vegAdded = false;
        let failedCount = 0;
        for (const order of orders) {
            if (order.vegetable) continue;
            try {
                const products = await productService.getProductsByIds(order.items.map(i => i.productId));
                const view = orderMessageView(order, products, member.name, branch.name);
                // the new order carries the product photo; ordered / received are text only
                const options = { message_thread_id: branch.threadIds!.order, reply_markup: view.keyboard };
                let sent;
                try {
                    if (!products[0]) throw new Error('no product');
                    sent = await sendProductPhoto(ctx.api, products[0], (photo) => ctx.api.sendPhoto(branch.orderGroupId!, photo, { caption: view.text, ...options }));
                } catch {
                    sent = await ctx.api.sendMessage(branch.orderGroupId!, view.text, options); // no photo: text
                }
                await orderService.setGroupMessageId(order._id, sent.message_id);
            } catch (err) {
                console.error("send order to group failed:", err);
                failed.push(order);
            }
        }
        failedCount = failed.length;

        // more vegetables for an order that has not gone to the driver yet: they are added to it
        if (vegItems.length > 0) {
            if (existing && await orderService.addVegetables(existing._id, vegItems)) vegAdded = true;
            else {
                await orderService.restoreItems(member._id, branch._id, vegItems);
                failedCount++;
            }
        }

        if (failed.length > 0) {
            await orderService.restoreToDraft(failed); // those products stay selected, manager can retry
        }
        const attempts = orders.filter(o => !o.vegetable).length + (vegItems.length > 0 ? 1 : 0);
        if (failedCount > 0 && failedCount === attempts && !vegPlaced) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.sendFailed'), show_alert: true });
            return;
        }

        await clearBasket(ctx);
        if (orders.some(o => !o.vegetable) || failedCount > 0) {
            await ctx.reply(t(ctx.lang, failedCount > 0 ? 'order.sendFailed' : 'order.sent'));
        }
        const date = dayLabel(ctx.lang, vegetableDeliveryDate());
        if (vegPlaced && driver) await ctx.reply(t(ctx.lang, 'order.sentVeg', { driver: driver.name, date }));
        if (vegAdded && driver) await ctx.reply(t(ctx.lang, 'order.vegAdded', { driver: driver.name, date }));
        await ctx.answerCallbackQuery();
    }

    bot.callbackQuery('order_submit', async (ctx) => {
        const p = await prepareSubmit(ctx);
        if (!p) return;
        if (p.existing) {
            // already ordered today: say so, and let the manager decide
            const by = await memberService.getMemberById(p.existing.requestedBy);
            const view = vegetableAlreadyView(ctx.lang, p.existing, by?.name ?? '—');
            await ctx.answerCallbackQuery();
            await ctx.reply(view.text, { reply_markup: view.keyboard });
            return;
        }
        await performSubmit(ctx, p);
    });

    // "Add to today's order" after the warning
    bot.callbackQuery('order_veg_add', async (ctx) => {
        const p = await prepareSubmit(ctx);
        if (!p) return;
        await ctx.deleteMessage().catch(() => {});
        await performSubmit(ctx, p);   // `existing` is looked up again: if it is gone, the vegetables go as a new order
    });

    bot.callbackQuery('order_veg_no', async (ctx) => {
        await ctx.answerCallbackQuery({ text: t(ctx.lang, 'common.cancelled') });
        await ctx.deleteMessage().catch(() => {});   // the basket is kept as it is
    });

    // 5. Cancel the basket
    bot.callbackQuery('order_cancel', async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (member?.branchId) {
            await orderService.cancelDraftFor(member._id, member.branchId);
        }
        await clearBasket(ctx);
        await ctx.reply(t(ctx.lang, 'common.cancelled'));
        await ctx.answerCallbackQuery();
    });

    // 6. Boss/admin: ORDER -> ORDERED
    bot.callbackQuery(/^order_ordered:/, async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        if (!member || !isBossOrAdmin(member)) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.onlyBoss'), show_alert: true });
            return;
        }
        const orderId = ctx.callbackQuery.data.split(':')[1];
        if (!Types.ObjectId.isValid(orderId)) {
            await ctx.answerCallbackQuery();
            return;
        }
        const order = await orderService.markOrdered(new Types.ObjectId(orderId), member._id);
        if (!order) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.alreadyChanged') });
            return;
        }
        const moved = await moveToTopic(ctx, order, 'ordered');
        if (!moved) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.moveFailed'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
    });

    // 6b. Cancel a new order from the group: the person who placed it, the branch's main
    // manager, a boss or an admin; only while nobody has marked it ordered yet
    bot.callbackQuery(/^order_cancel_new:/, async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        const order = await orderService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!member || !order || order.status !== OrderStatus.ORDER) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.alreadyChanged') });
            return;
        }
        const allowed = isBossOrAdmin(member)
            || member._id.equals(order.requestedBy)
            || (isManagerOf(member, order.branchId.toString()) && !isAssistant(member));
        if (!allowed) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.cantCancel'), show_alert: true });
            return;
        }
        const cancelled = await orderService.cancelNewOrder(order._id); // atomic: loses to a tap on "ordered"
        if (!cancelled) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.alreadyChanged') });
            return;
        }
        await ctx.answerCallbackQuery();
        await ctx.deleteMessage().catch(() => {});
        if (!cancelled.requestedBy.equals(member._id)) {
            const requester = await memberService.getMemberById(cancelled.requestedBy);
            if (requester) {
                await ctx.api.sendMessage(requester.telegramId, t(requester.language ?? DEFAULT_LANG, 'order.cancelledNotice', {
                    name: cancelled.items[0]?.name ?? '', by: member.name,
                })).catch(() => {});
            }
        }
    });

    // 7. Manager of that branch: ORDERED -> ARRIVED
    bot.callbackQuery(/^order_received:/, async (ctx) => {
        const member = await memberService.getMemberByTelegramId(ctx.from.id);
        const current = await orderService.getById(ctx.callbackQuery.data.split(':')[1]);
        if (!member || !current || !isManagerOf(member, current.branchId.toString())) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.onlyBranchManager'), show_alert: true });
            return;
        }
        const order = await orderService.markArrived(current._id, member._id);
        if (!order) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.alreadyChanged') });
            return;
        }
        const moved = await moveToTopic(ctx, order, 'arrived');
        if (!moved) {
            await ctx.answerCallbackQuery({ text: t(ctx.lang, 'order.moveFailed'), show_alert: true });
            return;
        }
        await ctx.answerCallbackQuery();
    });

    // Telegram can't move a message between topics: send a new one, delete the old one.
    async function moveToTopic(ctx: MyContext, order: Order, topic: 'ordered' | 'arrived'): Promise<boolean> {
        const branch = await branchService.getBranchById(order.branchId);
        if (!branch?.orderGroupId || !branch.threadIds) {
            console.error(`moveToTopic: branch ${order.branchId} has no group connected`);
            return false;
        }
        try {
            const requester = await memberService.getMemberById(order.requestedBy);
            const products = await productService.getProductsByIds(order.items.map(i => i.productId));
            const view = orderMessageView(order, products, requester?.name ?? '—', branch.name);
            const sent = await ctx.api.sendMessage(branch.orderGroupId, view.text, {
                message_thread_id: branch.threadIds[topic],
                reply_markup: view.keyboard,
            });
            // The old message: the one saved with the order, and the one that was just tapped (they are the same
            // unless the saved id is missing or stale, e.g. orders placed before it was saved).
            const tapped = ctx.callbackQuery?.message;
            const oldIds = new Set<number>();
            if (order.groupMessageId) oldIds.add(order.groupMessageId);
            if (tapped && tapped.chat.id === branch.orderGroupId && tapped.message_id !== sent.message_id) oldIds.add(tapped.message_id);
            for (const id of oldIds) {
                const deleted = await ctx.api.deleteMessage(branch.orderGroupId, id).then(() => true).catch((err) => {
                    console.error(`order group: could not delete message ${id} in chat ${branch.orderGroupId} (order ${order._id}): ${err.description ?? err.message}`);
                    return false;
                });
                // Telegram does not let a bot delete a message older than 48 hours. Turn the old copy into a short note
                // (which also takes its buttons off), so there is no second copy of the order that looks alive.
                if (!deleted) {
                    const note = `↪️ ${topic === 'ordered' ? "«Buyurtma qilindi»" : "«Qabul qilindi»"} bo'limiga ko'chirildi`;
                    const edited = await ctx.api.editMessageText(branch.orderGroupId, id, note).then(() => true).catch(() => false);
                    if (!edited) {
                        // a photo message has a caption, not a text
                        const captioned = await ctx.api.editMessageCaption(branch.orderGroupId, id, { caption: note }).then(() => true).catch(() => false);
                        if (!captioned) await ctx.api.editMessageReplyMarkup(branch.orderGroupId, id, { reply_markup: undefined }).catch(() => {});
                    }
                }
            }
            await orderService.setGroupMessageId(order._id, sent.message_id);
            return true;
        } catch (err) {
            console.error("moveToTopic failed:", err);
            return false;
        }
    }
}
// From 22:30 until midnight, a branch with a vegetable driver that has not ordered for tomorrow morning is reminded:
// its manager and assistants each get one message per morning.
export function startVegetableReminders(bot: Bot<MyContext>) {
    async function run() {
        try {
            if (!inVegetableReminderWindow()) return;
            const deliveryDate = vegetableDeliveryDate(nowInSeoul());
            for (const branch of await branchService.getBranchesWithVegDriver()) {
                if (await orderService.getVegetableOrder(branch._id, deliveryDate)) continue;   // already ordered
                if (!(await branchService.claimVegReminder(branch._id, deliveryDate))) continue;   // already reminded
                let reached = 0;
                for (const m of await memberService.getManagersByBranch(branch._id)) {
                    const lang = m.language ?? DEFAULT_LANG;
                    const ok = await bot.api.sendMessage(m.telegramId, t(lang, 'veg.reminder', { date: dayLabel(lang, deliveryDate), branch: branch.name }))
                        .then(() => true)
                        .catch((err) => { console.error(`vegetable reminder to ${m.telegramId} failed: ${err.description ?? err.message}`); return false; });
                    if (ok) reached++;
                }
                console.log(`vegetable reminder: ${branch.name}, reached ${reached} message(s)`);
                if (reached === 0) await branchService.releaseVegReminder(branch._id);   // nobody got it: try again at the next run
            }
        } catch (err) {
            console.error('vegetable reminder run failed:', err);
        }
    }
    run();
    setInterval(run, 10 * 60 * 1000).unref();
}

// At 00:01 the driver of each branch gets that branch's vegetable order, everything ordered since noon the day before.
// The bot checks every minute; an order that could not be sent (no driver, or the message failed) is tried again on the next check.
export function startVegetableDispatch(bot: Bot<MyContext>) {
    async function run() {
        try {
            const now = nowInSeoul();
            if (now.getUTCHours() === 0 && now.getUTCMinutes() === 0) return;   // 00:00 is still the last minute to order
            const morning = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
            for (const pending of await orderService.getVegetableOrdersToDispatch(morning)) {
                const order = await orderService.claimVegetableDispatch(pending._id);
                if (!order) continue;   // another run took it
                try {
                    const branch = await branchService.getBranchById(order.branchId);
                    const driver = branch?.vegetableDriverId ? await memberService.getMemberById(branch.vegetableDriverId) : null;
                    if (!branch || !driver || driver.type !== MemberType.VEG_DRIVER || driver.status !== MemberStatus.ACTIVE) {
                        console.error(`vegetable order ${order._id}: ${branch?.name ?? 'the branch'} has no vegetable driver, it stays pending`);
                        await orderService.releaseVegetableDispatch(order._id);
                        continue;
                    }
                    const requester = await memberService.getMemberById(order.requestedBy);
                    const products = await productService.getProductsByIds(order.items.map(i => i.productId));
                    const view = vegetableOrderView(driver.language ?? DEFAULT_LANG, branch.name, requester?.name ?? '—', order, products);
                    const sent = await bot.api.sendMessage(driver.telegramId, view.text);
                    await orderService.markVegetableDispatched(order._id, driver._id, sent.message_id);
                    console.log(`vegetable dispatch: ${branch.name} -> ${driver.name}`);
                } catch (err: any) {
                    console.error(`vegetable dispatch of order ${order._id} failed: ${err.description ?? err.message}`);
                    await orderService.releaseVegetableDispatch(order._id);
                }
            }
        } catch (err) {
            console.error('vegetable dispatch run failed:', err);
        }
    }
    run();
    setInterval(run, 60 * 1000).unref();
}
