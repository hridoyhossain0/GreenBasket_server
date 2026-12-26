import type { Request, Response } from 'express';
import { getAuthUserOrThrow } from '../../middlewares/auth.ts';
import { asyncHandler } from '../../utils/asyncHandler.ts';
import { ApiError } from '../../utils/apiError.ts';
import { sendSuccess } from '../../utils/http.ts';
import { readLocalProductImage } from './uploads.storage.ts';
import { uploadsService } from './uploads.service.ts';

const MEDIA_FILENAME_PATTERN = /^[a-f0-9-]{36}\.(jpg|png|webp)$/i;

const MEDIA_CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const uploadProductImage = asyncHandler(async (req: Request, res: Response) => {
  const authUser = getAuthUserOrThrow(req);
  const result = await uploadsService.uploadProductImage(authUser, req.file);
  return sendSuccess(res, result, 201);
});

const serveProductImage = asyncHandler(async (req: Request, res: Response) => {
  const filename = req.params.filename;
  if (typeof filename !== 'string' || !MEDIA_FILENAME_PATTERN.test(filename)) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested image was not found.');
  }

  const extension = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  const contentType = MEDIA_CONTENT_TYPES[extension];
  if (!contentType) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested image was not found.');
  }

  const file = await readLocalProductImage(filename);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(file.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.status(200).send(file);
});

export const uploadsController = {
  uploadProductImage,
  serveProductImage,
};

export default uploadsController;
