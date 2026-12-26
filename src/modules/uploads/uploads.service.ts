import type { AuthUser } from '../../middlewares/auth.ts';
import { ApiError } from '../../utils/apiError.ts';
import { storesService } from '../stores/stores.service.ts';
import { storeUploadedProductImage } from './uploads.storage.ts';
import { MAX_UPLOAD_BYTES, type UploadResult, type UploadedFileLike } from './uploads.model.ts';
import { parseUploadedImage } from './uploads.validation.ts';

const uploadProductImage = async (
  authUser: AuthUser,
  file: UploadedFileLike | undefined,
): Promise<UploadResult> => {
  if (authUser.role !== 'STORE_MANAGER') {
    throw new ApiError(403, 'FORBIDDEN', 'Only Store Managers can upload product images.');
  }

  // Enforce assigned-store ownership and active status before validating or storing bytes.
  await storesService.getStoreForManager(authUser.id, authUser.assignedStoreId);

  if (file && typeof file.size === 'number' && file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, 'FILE_TOO_LARGE', 'Image files must be 5 MB or smaller.', {
      field: 'file',
      maxBytes: MAX_UPLOAD_BYTES,
    });
  }

  const image = parseUploadedImage(file);
  return storeUploadedProductImage(image);
};

export const uploadsService = {
  uploadProductImage,
};

export default uploadsService;
