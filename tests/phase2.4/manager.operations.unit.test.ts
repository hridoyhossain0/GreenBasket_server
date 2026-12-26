import assert from 'node:assert/strict';
import test from 'node:test';
import { parseListManagerProductsQuery } from '../../src/modules/products/products.validation.ts';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
} from '../../src/modules/uploads/uploads.model.ts';
import {
  detectUploadMimeType,
  parseUploadedImage,
} from '../../src/modules/uploads/uploads.validation.ts';

const makePng = (width = 1, height = 1): Buffer => {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = 6;
  return buffer;
};

const makeJpeg = (width = 640, height = 480): Buffer => {
  const buffer = Buffer.alloc(21);
  buffer[0] = 0xff;
  buffer[1] = 0xd8;
  buffer[2] = 0xff;
  buffer[3] = 0xc0;
  buffer.writeUInt16BE(17, 4);
  buffer[6] = 8;
  buffer.writeUInt16BE(height, 7);
  buffer.writeUInt16BE(width, 9);
  buffer[11] = 3;
  return buffer;
};

const makeWebpVp8x = (width = 800, height = 600): Buffer => {
  const buffer = Buffer.alloc(30);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(22, 4);
  buffer.write('WEBP', 8, 'ascii');
  buffer.write('VP8X', 12, 'ascii');
  buffer.writeUInt32LE(10, 16);
  const widthMinusOne = width - 1;
  const heightMinusOne = height - 1;
  buffer[24] = widthMinusOne & 0xff;
  buffer[25] = (widthMinusOne >> 8) & 0xff;
  buffer[26] = (widthMinusOne >> 16) & 0xff;
  buffer[27] = heightMinusOne & 0xff;
  buffer[28] = (heightMinusOne >> 8) & 0xff;
  buffer[29] = (heightMinusOne >> 16) & 0xff;
  return buffer;
};

const expectApiError = (fn: () => unknown, status: number, code: string) => {
  assert.throws(fn, (error: unknown) => {
    const value = error as { statusCode?: number; code?: string };
    assert.equal(value.statusCode, status);
    assert.equal(value.code, code);
    return true;
  });
};

test('parseListManagerProductsQuery validates search, active filter and pagination', () => {
  assert.deepEqual(parseListManagerProductsQuery({}), { page: 1, limit: 12 });
  assert.deepEqual(
    parseListManagerProductsQuery({ q: '  Fresh   APPLES  ', isActive: 'true', page: '2', limit: '8' }),
    { q: 'Fresh APPLES', isActive: true, page: 2, limit: 8 },
  );
  assert.deepEqual(parseListManagerProductsQuery({ isActive: 'false' }), {
    isActive: false,
    page: 1,
    limit: 12,
  });
});

test('parseListManagerProductsQuery rejects malformed filters', () => {
  expectApiError(() => parseListManagerProductsQuery({ page: '0' }), 400, 'VALIDATION_ERROR');
  expectApiError(() => parseListManagerProductsQuery({ limit: '51' }), 400, 'VALIDATION_ERROR');
  expectApiError(() => parseListManagerProductsQuery({ isActive: 'yes' }), 400, 'VALIDATION_ERROR');
  expectApiError(() => parseListManagerProductsQuery({ q: ['a', 'b'] }), 400, 'VALIDATION_ERROR');
  expectApiError(
    () => parseListManagerProductsQuery({ q: 'x'.repeat(121) }),
    400,
    'VALIDATION_ERROR',
  );
});

test('upload signature detection accepts JPEG, PNG and WebP only', () => {
  assert.equal(detectUploadMimeType(makePng()), 'image/png');
  assert.equal(detectUploadMimeType(makeJpeg()), 'image/jpeg');
  assert.equal(detectUploadMimeType(makeWebpVp8x()), 'image/webp');
  assert.equal(detectUploadMimeType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(detectUploadMimeType(Buffer.from('GIF89a')), null);
  assert.equal(detectUploadMimeType(Buffer.from('not-an-image')), null);
});

test('parseUploadedImage returns validated metadata for supported images', () => {
  const png = parseUploadedImage({
    buffer: makePng(120, 80),
    mimetype: 'image/png',
    size: makePng(120, 80).length,
  });
  assert.equal(png.mimeType, 'image/png');
  assert.equal(png.extension, 'png');
  assert.equal(png.width, 120);
  assert.equal(png.height, 80);

  const jpeg = parseUploadedImage({ buffer: makeJpeg(640, 480), mimetype: 'image/jpeg' });
  assert.deepEqual(
    { mimeType: jpeg.mimeType, extension: jpeg.extension, width: jpeg.width, height: jpeg.height },
    { mimeType: 'image/jpeg', extension: 'jpg', width: 640, height: 480 },
  );

  const webp = parseUploadedImage({
    buffer: makeWebpVp8x(800, 600),
    mimetype: 'application/octet-stream',
  });
  assert.deepEqual(
    { mimeType: webp.mimeType, extension: webp.extension, width: webp.width, height: webp.height },
    { mimeType: 'image/webp', extension: 'webp', width: 800, height: 600 },
  );
});

test('parseUploadedImage enforces presence, type, declared MIME, dimensions and size', () => {
  expectApiError(() => parseUploadedImage(undefined), 400, 'UPLOAD_FILE_REQUIRED');
  expectApiError(
    () => parseUploadedImage({ buffer: Buffer.alloc(0), mimetype: 'image/png' }),
    400,
    'UPLOAD_FILE_REQUIRED',
  );
  expectApiError(
    () => parseUploadedImage({ buffer: Buffer.from('hello'), mimetype: 'image/png' }),
    400,
    'UNSUPPORTED_FILE_TYPE',
  );
  expectApiError(
    () => parseUploadedImage({ buffer: makeJpeg(), mimetype: 'image/png' }),
    400,
    'UNSUPPORTED_FILE_TYPE',
  );
  expectApiError(
    () => parseUploadedImage({ buffer: makePng(4097, 100), mimetype: 'image/png' }),
    400,
    'INVALID_IMAGE_DIMENSIONS',
  );
  expectApiError(
    () => parseUploadedImage({ buffer: makePng(100, 4097), mimetype: 'image/png' }),
    400,
    'INVALID_IMAGE_DIMENSIONS',
  );
  expectApiError(
    () =>
      parseUploadedImage({
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        mimetype: 'image/png',
      }),
    400,
    'INVALID_IMAGE_DIMENSIONS',
  );

  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  makePng().copy(oversized);
  expectApiError(
    () => parseUploadedImage({ buffer: oversized, mimetype: 'image/png', size: oversized.length }),
    413,
    'FILE_TOO_LARGE',
  );

  assert.deepEqual([...ALLOWED_UPLOAD_MIME_TYPES], ['image/jpeg', 'image/png', 'image/webp']);
});
