import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  SERVER_PUBLIC_URL,
  UPLOAD_ACCESS_KEY,
  UPLOAD_BUCKET,
  UPLOAD_DIR,
  UPLOAD_ENDPOINT,
  UPLOAD_PROVIDER,
  UPLOAD_PUBLIC_BASE_URL,
  UPLOAD_SECRET_KEY,
} from '../../config/env.ts';
import { ApiError } from '../../utils/apiError.ts';
import type { ParsedUploadImage, UploadResult } from './uploads.model.ts';

const PUBLIC_MEDIA_PREFIX = '/media';

const getPublicBaseUrl = (): string => {
  const configured = UPLOAD_PUBLIC_BASE_URL();
  const base = configured ?? `${SERVER_PUBLIC_URL()}${PUBLIC_MEDIA_PREFIX}`;
  return base.replace(/\/+$/, '');
};

const uploadFailedError = (): ApiError =>
  new ApiError(503, 'UPLOAD_FAILED', 'The image could not be stored. Please try again later.');

const writeLocalImage = async (storageKey: string, image: ParsedUploadImage): Promise<string> => {
  const root = path.resolve(UPLOAD_DIR());
  const filePath = path.resolve(root, storageKey);
  const rootPrefix = `${root}${path.sep}`;
  if (!filePath.startsWith(rootPrefix)) {
    throw uploadFailedError();
  }

  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, image.buffer, { flag: 'wx' });
  } catch {
    throw uploadFailedError();
  }

  return `${getPublicBaseUrl()}/${storageKey}`;
};

const writeR2Image = async (storageKey: string, image: ParsedUploadImage): Promise<string> => {
  const bucket = UPLOAD_BUCKET();
  const accessKeyId = UPLOAD_ACCESS_KEY();
  const secretAccessKey = UPLOAD_SECRET_KEY();
  const endpoint = UPLOAD_ENDPOINT();
  const publicBase = UPLOAD_PUBLIC_BASE_URL();

  if (!bucket || !accessKeyId || !secretAccessKey || !endpoint || !publicBase) {
    throw uploadFailedError();
  }

  try {
    const client = new S3Client({
      region: 'auto',
      endpoint,
      forcePathStyle: false,
      credentials: { accessKeyId, secretAccessKey },
    });

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: storageKey,
        Body: image.buffer,
        ContentType: image.mimeType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
  } catch {
    throw uploadFailedError();
  }

  return `${publicBase.replace(/\/+$/, '')}/${storageKey}`;
};

export const storeUploadedProductImage = async (image: ParsedUploadImage): Promise<UploadResult> => {
  const storageKey = `products/${randomUUID()}.${image.extension}`;
  const provider = UPLOAD_PROVIDER();

  let url: string;
  if (provider === 'local') {
    url = await writeLocalImage(storageKey, image);
  } else if (provider === 'r2') {
    url = await writeR2Image(storageKey, image);
  } else {
    throw uploadFailedError();
  }

  return {
    url,
    storageKey,
    mimeType: image.mimeType,
    sizeBytes: image.sizeBytes,
    width: image.width,
    height: image.height,
  };
};

export const readLocalProductImage = async (filename: string): Promise<Buffer> => {
  const root = path.resolve(UPLOAD_DIR());
  const filePath = path.resolve(root, 'products', filename);
  const rootPrefix = `${root}${path.sep}`;
  if (!filePath.startsWith(rootPrefix)) {
    throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested image was not found.');
  }

  try {
    return await readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'The requested image was not found.');
    }
    throw uploadFailedError();
  }
};
