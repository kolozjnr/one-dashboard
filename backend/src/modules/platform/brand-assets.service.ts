import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { access as fsAccess, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  BRAND_ASSET_CONTENT_TYPES,
  BRAND_ASSET_FILE_PATTERN,
  BRAND_ASSET_MAX_BYTES,
  BRAND_ASSET_URL_PATTERN,
  BRAND_ASSET_URL_PREFIX,
  type BrandAssetKind,
} from './platform.constants';

export interface UploadedBrandFile {
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer: Buffer;
}

export interface StoredBrandAsset {
  fileName: string;
  url: string;
  kind: BrandAssetKind;
  contentType: string;
  size: number;
  width: number | null;
  height: number | null;
}

interface DetectedImage {
  ext: 'png' | 'jpg' | 'webp' | 'svg' | 'ico';
  contentType: string;
  width: number | null;
  height: number | null;
  bytes: Buffer;
}

const ALLOWED_MIMETYPES: Record<DetectedImage['ext'], string[]> = {
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
  webp: ['image/webp'],
  svg: ['image/svg+xml'],
  ico: ['image/x-icon', 'image/vnd.microsoft.icon', 'image/ico'],
};

const MIN_DIMENSION = 8;
const MAX_DIMENSION = 4096;
const MAX_SVG_BYTES = 256 * 1024;

/**
 * Conservative SVG sanitizer: rather than stripping unknown markup, documents that
 * contain any scripting, event handlers, external references, embedded content, XML
 * entities or CSS imports are rejected outright. Only a simple static SVG survives.
 */
export function sanitizeSvg(bytes: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BadRequestException('SVG must be valid UTF-8 text');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!/<svg[\s>]/i.test(text) || !/<\/svg\s*>/i.test(text)) {
    throw new BadRequestException('Uploaded SVG is not a complete SVG document');
  }
  const forbidden: Array<{ pattern: RegExp; reason: string }> = [
    { pattern: /<!doctype/i, reason: 'DOCTYPE declarations are not allowed in SVG uploads' },
    { pattern: /<!entity/i, reason: 'XML entity declarations are not allowed in SVG uploads' },
    { pattern: /<\?xml-stylesheet/i, reason: 'External stylesheets are not allowed in SVG uploads' },
    { pattern: /<!\[cdata\[/i, reason: 'CDATA sections are not allowed in SVG uploads' },
    { pattern: /<script\b/i, reason: 'Scripts are not allowed in SVG uploads' },
    { pattern: /<handler\b/i, reason: 'Handlers are not allowed in SVG uploads' },
    { pattern: /<(animate|animatetransform|animatemotion|set|discard)\b/i, reason: 'Animation elements are not allowed in SVG uploads' },
    { pattern: /<foreignobject\b/i, reason: 'foreignObject is not allowed in SVG uploads' },
    { pattern: /<iframe\b/i, reason: 'Embedded frames are not allowed in SVG uploads' },
    { pattern: /<embed\b/i, reason: 'Embedded content is not allowed in SVG uploads' },
    { pattern: /<object\b/i, reason: 'Embedded content is not allowed in SVG uploads' },
    { pattern: /<audio\b/i, reason: 'Audio is not allowed in SVG uploads' },
    { pattern: /<video\b/i, reason: 'Video is not allowed in SVG uploads' },
    { pattern: /<image\b/i, reason: 'Embedded images are not allowed in SVG uploads' },
    { pattern: /<feimage\b/i, reason: 'Embedded images are not allowed in SVG uploads' },
    { pattern: /[\s"'`/]on[a-z]+\s*=/i, reason: 'Event handler attributes are not allowed in SVG uploads' },
    { pattern: /javascript\s*:/i, reason: 'JavaScript URIs are not allowed in SVG uploads' },
    { pattern: /vbscript\s*:/i, reason: 'Script URIs are not allowed in SVG uploads' },
    { pattern: /(?:xlink:href|href)\s*=\s*["']?\s*(?!#)/i, reason: 'External references are not allowed in SVG uploads' },
    { pattern: /@import/i, reason: 'CSS imports are not allowed in SVG uploads' },
    { pattern: /expression\s*\(/i, reason: 'CSS expressions are not allowed in SVG uploads' },
    { pattern: /behavior\s*:/i, reason: 'CSS behaviors are not allowed in SVG uploads' },
    { pattern: /url\s*\(\s*["']?\s*(?!#)/i, reason: 'External url() references are not allowed in SVG uploads' },
  ];
  for (const { pattern, reason } of forbidden) {
    if (pattern.test(text)) throw new BadRequestException(reason);
  }
  return text.trim();
}

function pngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4) return null;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = buffer[offset + 1];
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 4 > buffer.length) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (offset + 9 > buffer.length) break;
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 30) return null;
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buffer.readUIntLE(24, 3);
    const height = 1 + buffer.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8 ') {
    if (buffer.length < 30 || buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (buffer[20] !== 0x2f) return null;
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

function icoDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 22) return null;
  const count = buffer.readUInt16LE(4);
  if (count < 1) return null;
  const width = buffer[6] === 0 ? 256 : buffer[6];
  const height = buffer[7] === 0 ? 256 : buffer[7];
  return { width, height };
}

export function detectImage(buffer: Buffer): Omit<DetectedImage, 'bytes'> {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    const dims = pngDimensions(buffer);
    if (!dims) throw new BadRequestException('PNG image is truncated or invalid');
    return { ext: 'png', contentType: 'image/png', ...dims };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    const dims = jpegDimensions(buffer);
    if (!dims) throw new BadRequestException('JPEG image is truncated or has no readable dimensions');
    return { ext: 'jpg', contentType: 'image/jpeg', ...dims };
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const dims = webpDimensions(buffer);
    if (!dims) throw new BadRequestException('WebP image is truncated or invalid');
    return { ext: 'webp', contentType: 'image/webp', ...dims };
  }
  if (buffer.length >= 6 && buffer.readUInt16LE(0) === 0 && buffer.readUInt16LE(2) === 1 && buffer.readUInt16LE(4) >= 1) {
    const dims = icoDimensions(buffer);
    if (!dims) throw new BadRequestException('ICO image is invalid');
    return { ext: 'ico', contentType: 'image/x-icon', ...dims };
  }
  const text = buffer.toString('utf8', 0, Math.min(buffer.length, 512)).trimStart();
  if (text.startsWith('<') && /<svg[\s>]/i.test(buffer.toString('utf8', 0, Math.min(buffer.length, 2048)))) {
    return { ext: 'svg', contentType: 'image/svg+xml', width: null, height: null };
  }
  throw new BadRequestException('Unsupported file type. Upload a PNG, JPEG, WebP, ICO or sanitized SVG image.');
}

/**
 * Content-addressed brand asset storage. Assets live outside the public web root in a
 * private directory and are only reachable through the guarded public asset route,
 * which serves them with safe content types and a restrictive CSP for SVG.
 */
@Injectable()
export class BrandAssetsService {
  private readonly logger = new Logger(BrandAssetsService.name);

  constructor(private readonly config: ConfigService) {}

  storageRoot(): string {
    const configured = this.config.get<string>('PLATFORM_ASSET_STORAGE_DIR')?.trim();
    return resolve(configured || join(process.cwd(), 'storage', 'assets'));
  }

  private pathFor(fileName: string): string {
    if (!BRAND_ASSET_FILE_PATTERN.test(fileName)) throw new BadRequestException('Invalid asset name');
    const root = this.storageRoot();
    const target = resolve(root, fileName);
    if (target !== root && !target.startsWith(`${root}${sep}`)) throw new BadRequestException('Invalid asset name');
    return target;
  }

  async store(kind: BrandAssetKind, file: UploadedBrandFile | undefined): Promise<StoredBrandAsset> {
    if (!file?.buffer?.length) throw new BadRequestException('An image file is required');
    if (file.buffer.length > BRAND_ASSET_MAX_BYTES) throw new BadRequestException('Brand assets must be 2 MB or smaller');
    const detected = detectImage(file.buffer);
    const allowed = ALLOWED_MIMETYPES[detected.ext];
    const claimed = (file.mimetype ?? '').toLowerCase().split(';')[0].trim();
    if (claimed && !allowed.includes(claimed)) {
      throw new BadRequestException('The uploaded file type does not match its contents');
    }
    if (detected.ext === 'ico' && kind !== 'favicon') {
      throw new BadRequestException('ICO files are only accepted for the favicon');
    }
    let bytes = file.buffer;
    let width = detected.width;
    let height = detected.height;
    if (detected.ext === 'svg') {
      if (bytes.length > MAX_SVG_BYTES) throw new BadRequestException('SVG files must be 256 KB or smaller');
      const sanitized = sanitizeSvg(bytes);
      bytes = Buffer.from(sanitized, 'utf8');
    } else {
      if (!width || !height) throw new BadRequestException('Could not read image dimensions');
      if (kind === 'favicon' && width !== height) throw new BadRequestException('Favicon images must be square');
      const min = kind === 'favicon' ? 8 : MIN_DIMENSION;
      const max = kind === 'favicon' ? 1024 : MAX_DIMENSION;
      if (width < min || height < min || width > max || height > max) {
        throw new BadRequestException(
          kind === 'favicon' ? 'Favicon must be between 8x8 and 1024x1024 pixels' : 'Logo images must be between 8 and 4096 pixels in each dimension',
        );
      }
    }

    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const fileName = `${kind.toLowerCase()}-${digest}.${detected.ext}`;
    const root = this.storageRoot();
    await mkdir(root, { recursive: true, mode: 0o700 });
    const target = this.pathFor(fileName);
    try {
      await writeFile(target, bytes, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    return {
      fileName,
      url: `${BRAND_ASSET_URL_PREFIX}${fileName}`,
      kind,
      contentType: detected.contentType,
      size: bytes.length,
      width,
      height,
    };
  }

  async read(fileName: string): Promise<{ data: Buffer; contentType: string; fileName: string }> {
    const target = this.pathFor(fileName);
    let data: Buffer;
    try {
      data = await readFile(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException('Asset not found');
      throw error;
    }
    const ext = fileName.split('.').pop() ?? '';
    const contentType = BRAND_ASSET_CONTENT_TYPES[ext];
    if (!contentType) throw new NotFoundException('Asset not found');
    return { data, contentType, fileName };
  }

  isManagedUrl(url: string | null | undefined): url is string {
    return Boolean(url && BRAND_ASSET_URL_PATTERN.test(url));
  }

  fileNameFromUrl(url: string): string | null {
    if (!this.isManagedUrl(url)) return null;
    return url.slice(BRAND_ASSET_URL_PREFIX.length);
  }

  async exists(url: string | null | undefined): Promise<boolean> {
    if (!url) return false;
    const fileName = this.fileNameFromUrl(url);
    if (!fileName) return false;
    try {
      await fsAccess(this.pathFor(fileName));
      return true;
    } catch {
      return false;
    }
  }

  async removeByUrl(url: string | null | undefined): Promise<void> {
    if (!url) return;
    const fileName = this.fileNameFromUrl(url);
    if (!fileName) return;
    try {
      await unlink(this.pathFor(fileName));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Could not remove brand asset ${fileName}: ${(error as Error).message}`);
      }
    }
  }
}

export function isSvgContentType(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('image/svg+xml');
}
