import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator';
import { BrandAssetsService, isSvgContentType } from './brand-assets.service';
import { PlatformSettingsService } from './platform-settings.service';

// Public brand surface used by the sign-in page, public marketing site and emails.
@ApiTags('platform')
@Controller('platform')
export class PlatformPublicController {
  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly assets: BrandAssetsService,
  ) {}

  @Get('branding') @Public()
  branding() { return this.settings.getPublicBranding(); }

  // Serves uploaded brand images from private storage. Content-addressed names make
  // long-lived immutable caching safe; SVG gets a sandboxing CSP as defense in depth
  // on top of upload-time sanitization.
  @Get('assets/:fileName') @Public()
  async asset(@Param('fileName') fileName: string, @Res() response: Response) {
    const file = await this.assets.read(fileName);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Length', String(file.data.length));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (isSvgContentType(file.contentType)) {
      response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
    response.send(file.data);
  }
}
