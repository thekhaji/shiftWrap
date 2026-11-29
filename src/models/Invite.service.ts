import crypto from 'crypto';
import { Types } from 'mongoose';
import BossInviteModel, { BossInvite } from '../schema/BossInvite.model';

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

class InviteService {
    async createBossInvite(createdBy: Types.ObjectId): Promise<string> {
        const token = crypto.randomBytes(16).toString('base64url');
        await BossInviteModel.create({ token, createdBy, expiresAt: new Date(Date.now() + INVITE_TTL_MS) });
        return token;
    }

    // one driver serves every Express branch, so the link is not tied to a branch
    async createDriverInvite(createdBy: Types.ObjectId): Promise<string> {
        const token = crypto.randomBytes(16).toString('base64url');
        await BossInviteModel.create({ token, createdBy, role: 'DRIVER', expiresAt: new Date(Date.now() + INVITE_TTL_MS) });
        return token;
    }

    // a vegetable driver: assigned to branches by the admin afterwards
    async createVegDriverInvite(createdBy: Types.ObjectId): Promise<string> {
        const token = crypto.randomBytes(16).toString('base64url');
        await BossInviteModel.create({ token, createdBy, role: 'VEG_DRIVER', expiresAt: new Date(Date.now() + INVITE_TTL_MS) });
        return token;
    }

    // the owner of a guest restaurant joins with this link
    async createGuestInvite(createdBy: Types.ObjectId, guestBranchId: Types.ObjectId): Promise<string> {
        const token = crypto.randomBytes(16).toString('base64url');
        await BossInviteModel.create({ token, createdBy, role: 'GUEST', guestBranchId, expiresAt: new Date(Date.now() + INVITE_TTL_MS) });
        return token;
    }

    // look at a link without using it up
    async peek(token: string): Promise<BossInvite | null> {
        return BossInviteModel.findOne({ token, usedAt: null, expiresAt: { $gt: new Date() } }).lean<BossInvite>();
    }

    async isValid(token: string): Promise<boolean> {
        return !!(await BossInviteModel.exists({ token, usedAt: null, expiresAt: { $gt: new Date() } }));
    }

    // atomic, so one link can never register two people
    async consume(token: string, telegramId: number): Promise<BossInvite | null> {
        return BossInviteModel.findOneAndUpdate(
            { token, usedAt: null, expiresAt: { $gt: new Date() } },
            { $set: { usedAt: new Date(), usedBy: telegramId } }
        ).lean<BossInvite>();
    }

    // give the link back when registration failed after consuming it
    async release(token: string): Promise<void> {
        await BossInviteModel.updateOne({ token }, { $unset: { usedAt: '', usedBy: '' } });
    }
}

export default InviteService;
