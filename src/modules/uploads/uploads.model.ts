export const ALLOWED_UPLOAD_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type UploadMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_WIDTH = MAX_IMAGE_DIMENSION;
export const MAX_IMAGE_HEIGHT = MAX_IMAGE_DIMENSION;

export interface UploadedFileLike {
  buffer?: Buffer;
  size?: number;
  mimetype?: string;
  originalname?: string;
}

export interface ParsedUploadImage {
  buffer: Buffer;
  mimeType: UploadMimeType;
  extension: 'jpg' | 'png' | 'webp';
  sizeBytes: number;
  width: number;
  height: number;
}

export interface UploadResult {
  url: string;
  storageKey: string;
  mimeType: UploadMimeType;
  sizeBytes: number;
  width: number;
  height: number;
}
