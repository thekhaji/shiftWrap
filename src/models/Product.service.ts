import { Types } from 'mongoose';
import ProductModel from '../schema/Product.model';
import BranchModel from '../schema/Branch.model';
import { Product, ProductInput } from '../libs/types/product';
import { CATEGORIES_WITHOUT_LINK, SUPPLIER_CATEGORIES } from '../libs/enums/product.enum';
import Errors, { HttpCode, Message } from '../libs/Errors';

class ProductService {
    private readonly productModel = ProductModel;

    // the whole catalog, for the admin's branch settings
    async getAllActiveProducts(): Promise<Product[]> {
        return this.productModel.find({ isActive: true }).sort({ name: 1 }).lean<Product[]>();
    }

    // what the admin granted to this branch's storage, plus every supplier product: those are open to all branches
    async getActiveProductsByBranch(branchId: Types.ObjectId): Promise<Product[]> {
        const branch = await BranchModel.findById(branchId).select('productIds').lean();
        if (!branch) return [];
        return this.productModel
            .find({ isActive: true, $or: [{ _id: { $in: branch.productIds ?? [] } }, { category: { $in: SUPPLIER_CATEGORIES } }] })
            .sort({ name: 1 })
            .lean<Product[]>();
    }

    async getProductsByIds(ids: Types.ObjectId[]): Promise<Product[]> {
        return this.productModel.find({ _id: { $in: ids } }).lean<Product[]>();
    }

    async getProduct(id: string): Promise<Product | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return this.productModel.findOne({ _id: id, isActive: true }).lean<Product>();
    }

    // admin edit of one field; the photo is only a Telegram file_id, never the image itself
    async updateProduct(id: string, patch: Partial<Pick<Product, 'name' | 'category' | 'imageFileId' | 'orderLink' | 'orderNote' | 'driverName'>>): Promise<Product | null> {
        if (patch.orderLink && !/^https?:\/\//i.test(patch.orderLink)) throw new Errors(HttpCode.BAD_REQUEST, Message.CREATE_FAILED);
        try {
            return await this.productModel.findOneAndUpdate({ _id: id, isActive: true }, { $set: patch }, { new: true }).lean<Product>();
        } catch (err: any) {
            if (err.code === 11000) throw new Errors(HttpCode.CONFLICT, Message.EXISTING_PRODUCT);
            throw err;
        }
    }

    // soft delete: old orders keep pointing at it
    async archiveProduct(id: string): Promise<Product | null> {
        if (!Types.ObjectId.isValid(id)) return null;
        return this.productModel.findOneAndUpdate({ _id: id, isActive: true }, { $set: { isActive: false } }, { new: true }).lean<Product>();
    }

    async createProduct(input: ProductInput): Promise<Product> {
        // vegetables and the supplier categories have no link or note: the manager only sets the quantity
        if (!CATEGORIES_WITHOUT_LINK.includes(input.category) && !input.orderLink && !input.orderNote) {
            throw new Errors(HttpCode.BAD_REQUEST, Message.CREATE_FAILED); // needs a hint how to buy it
        }
        if (input.orderLink && !/^https?:\/\//i.test(input.orderLink)) {
            throw new Errors(HttpCode.BAD_REQUEST, Message.CREATE_FAILED); // Telegram URL buttons need http(s)
        }
        try {
            const product = await this.productModel.create(input);
            return product.toObject() as Product;
        } catch (err: any) {
            if (err.code === 11000) throw new Errors(HttpCode.CONFLICT, Message.EXISTING_PRODUCT);
            throw err;
        }
    }
}

export default ProductService;