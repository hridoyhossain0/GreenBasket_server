import { Router, type NextFunction, type Request, type Response } from 'express';
import multer, { MulterError } from 'multer';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { ApiError } from '../../utils/apiError.ts';
import { MAX_UPLOAD_BYTES } from './uploads.model.ts';
import { uploadsController } from './uploads.controller.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 10,
    parts: 12,
  },
});

const uploadSingleProductImage = (req: Request, res: Response, next: NextFunction) => {
  upload.single('file')(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        next(
          new ApiError(413, 'FILE_TOO_LARGE', 'Image files must be 5 MB or smaller.', {
            field: 'file',
            maxBytes: MAX_UPLOAD_BYTES,
          }),
        );
        return;
      }
      next(
        new ApiError(400, 'VALIDATION_ERROR', 'Upload must be multipart/form-data with one "file" field.', {
          field: 'file',
        }),
      );
      return;
    }

    next(
      new ApiError(400, 'VALIDATION_ERROR', 'Upload must be valid multipart/form-data.', {
        field: 'file',
      }),
    );
  });
};

export const uploadsRouter = Router();

uploadsRouter.post(
  '/uploads/product-image',
  requireAuth,
  requireRole('STORE_MANAGER'),
  uploadSingleProductImage,
  uploadsController.uploadProductImage,
);

export const mediaRouter = Router();

mediaRouter.get('/products/:filename', uploadsController.serveProductImage);

export default uploadsRouter;
