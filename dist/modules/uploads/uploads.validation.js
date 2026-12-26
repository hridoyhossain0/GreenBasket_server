import { ApiError } from '../../utils/apiError.js';
import { ALLOWED_UPLOAD_MIME_TYPES, MAX_IMAGE_DIMENSION, MAX_UPLOAD_BYTES, } from './uploads.model.js';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (buffer) => buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
const isJpeg = (buffer) => buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
const isWebp = (buffer) => buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP';
export const detectUploadMimeType = (buffer) => {
    if (isPng(buffer))
        return 'image/png';
    if (isJpeg(buffer))
        return 'image/jpeg';
    if (isWebp(buffer))
        return 'image/webp';
    return null;
};
const parsePngDimensions = (buffer) => {
    if (buffer.length < 24)
        return null;
    if (buffer.toString('ascii', 12, 16) !== 'IHDR')
        return null;
    if (buffer.readUInt32BE(8) !== 13)
        return null;
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width < 1 || height < 1)
        return null;
    return { width, height };
};
const isJpegStartOfFrame = (marker) => marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc;
const parseJpegDimensions = (buffer) => {
    if (buffer.length < 4 || !isJpeg(buffer))
        return null;
    let offset = 2;
    while (offset < buffer.length) {
        if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
        }
        while (offset < buffer.length && buffer[offset] === 0xff)
            offset += 1;
        if (offset >= buffer.length)
            return null;
        const marker = buffer[offset];
        offset += 1;
        if (marker === 0x00)
            continue;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
            continue;
        if (marker === 0xd9 || marker === 0xda)
            return null;
        if (offset + 2 > buffer.length)
            return null;
        const segmentLength = buffer.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buffer.length)
            return null;
        if (isJpegStartOfFrame(marker)) {
            if (segmentLength < 7)
                return null;
            const height = buffer.readUInt16BE(offset + 3);
            const width = buffer.readUInt16BE(offset + 5);
            if (width < 1 || height < 1)
                return null;
            return { width, height };
        }
        offset += segmentLength;
    }
    return null;
};
const readUInt24LE = (buffer, offset) => buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
const parseWebpDimensions = (buffer) => {
    if (buffer.length < 20 || !isWebp(buffer))
        return null;
    const riffSize = buffer.readUInt32LE(4);
    if (riffSize < 4 || riffSize + 8 > buffer.length)
        return null;
    const chunkType = buffer.toString('ascii', 12, 16);
    const chunkSize = buffer.readUInt32LE(16);
    if (chunkSize < 1 || 20 + chunkSize > buffer.length)
        return null;
    if (chunkType === 'VP8X') {
        if (chunkSize < 10 || buffer.length < 30)
            return null;
        const width = readUInt24LE(buffer, 24) + 1;
        const height = readUInt24LE(buffer, 27) + 1;
        if (width < 1 || height < 1)
            return null;
        return { width, height };
    }
    if (chunkType === 'VP8 ') {
        if (chunkSize < 10 || buffer.length < 30)
            return null;
        if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a)
            return null;
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        if (width < 1 || height < 1)
            return null;
        return { width, height };
    }
    if (chunkType === 'VP8L') {
        if (chunkSize < 5 || buffer.length < 25 || buffer[20] !== 0x2f)
            return null;
        const bits = buffer.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >>> 14) & 0x3fff) + 1;
        if (width < 1 || height < 1)
            return null;
        return { width, height };
    }
    return null;
};
const readImageDimensions = (buffer, mimeType) => {
    switch (mimeType) {
        case 'image/png':
            return parsePngDimensions(buffer);
        case 'image/jpeg':
            return parseJpegDimensions(buffer);
        case 'image/webp':
            return parseWebpDimensions(buffer);
        default:
            return null;
    }
};
export const parseUploadedImage = (file) => {
    if (!file || !file.buffer || file.buffer.length === 0) {
        throw new ApiError(400, 'UPLOAD_FILE_REQUIRED', 'A multipart "file" field with an image is required.', {
            field: 'file',
        });
    }
    const sizeBytes = file.buffer.length;
    if (sizeBytes > MAX_UPLOAD_BYTES || (typeof file.size === 'number' && file.size > MAX_UPLOAD_BYTES)) {
        throw new ApiError(413, 'FILE_TOO_LARGE', 'Image files must be 5 MB or smaller.', {
            field: 'file',
            maxBytes: MAX_UPLOAD_BYTES,
        });
    }
    const mimeType = detectUploadMimeType(file.buffer);
    if (!mimeType) {
        throw new ApiError(400, 'UNSUPPORTED_FILE_TYPE', 'Only JPEG, PNG and WebP images are allowed.', {
            field: 'file',
            allowedTypes: ALLOWED_UPLOAD_MIME_TYPES,
        });
    }
    // The declared part content type (when present) must agree with the detected file signature.
    // Generic binary types are tolerated because some clients omit a precise image MIME type.
    const declaredMimeType = typeof file.mimetype === 'string' ? file.mimetype.trim().toLowerCase() : '';
    if (declaredMimeType &&
        declaredMimeType !== 'application/octet-stream' &&
        declaredMimeType !== mimeType) {
        throw new ApiError(400, 'UNSUPPORTED_FILE_TYPE', 'The uploaded file content does not match its declared image type.', {
            field: 'file',
            allowedTypes: ALLOWED_UPLOAD_MIME_TYPES,
        });
    }
    const dimensions = readImageDimensions(file.buffer, mimeType);
    if (!dimensions) {
        throw new ApiError(400, 'INVALID_IMAGE_DIMENSIONS', 'The image file is malformed or has invalid dimensions.', {
            field: 'file',
        });
    }
    if (dimensions.width > MAX_IMAGE_DIMENSION || dimensions.height > MAX_IMAGE_DIMENSION) {
        throw new ApiError(400, 'INVALID_IMAGE_DIMENSIONS', `Image dimensions must not exceed ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION} pixels.`, {
            field: 'file',
            width: dimensions.width,
            height: dimensions.height,
            maxWidth: MAX_IMAGE_DIMENSION,
            maxHeight: MAX_IMAGE_DIMENSION,
        });
    }
    return {
        buffer: file.buffer,
        mimeType,
        extension: mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/png' ? 'png' : 'webp',
        sizeBytes,
        width: dimensions.width,
        height: dimensions.height,
    };
};
