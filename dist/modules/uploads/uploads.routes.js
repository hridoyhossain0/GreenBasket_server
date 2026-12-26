import { Router } from 'express';
import multer, { MulterError } from 'multer';
import { requireAuth, requireRole } from '../../middlewares/auth.js';
import { ApiError } from '../../utils/apiError.js';
import { MAX_UPLOAD_BYTES } from './uploads.model.js';
import { uploadsController } from './uploads.controller.js';
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
        fields: 10,
        parts: 12,
    },
});
const uploadSingleProductImage = (req, res, next) => {
    upload.single('file')(req, res, (error) => {
        if (!error) {
            next();
            return;
        }
        if (error instanceof MulterError) {
            if (error.code === 'LIMIT_FILE_SIZE') {
                next(new ApiError(413, 'FILE_TOO_LARGE', 'Image files must be 5 MB or smaller.', {
                    field: 'file',
                    maxBytes: MAX_UPLOAD_BYTES,
                }));
                return;
            }
            next(new ApiError(400, 'VALIDATION_ERROR', 'Upload must be multipart/form-data with one "file" field.', {
                field: 'file',
            }));
            return;
        }
        next(new ApiError(400, 'VALIDATION_ERROR', 'Upload must be valid multipart/form-data.', {
            field: 'file',
        }));
    });
};
export const uploadsRouter = Router();
uploadsRouter.post('/uploads/product-image', requireAuth, requireRole('STORE_MANAGER'), uploadSingleProductImage, uploadsController.uploadProductImage);
export const mediaRouter = Router();
mediaRouter.get('/products/:filename', uploadsController.serveProductImage);
export default uploadsRouter;
