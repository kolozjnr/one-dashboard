import { BadRequestException, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Public } from '../auth/public.decorator';
import { SkipCsrf } from '../auth/skip-csrf.decorator';
import { TrackingBatchDto } from './websites.dto';
import { WebsitesService } from './websites.service';

type RawRequest = Request & { rawBody?: Buffer };

@Controller('tracking')
export class TrackingController {
  constructor(private readonly websites: WebsitesService) {}

  @Public()
  @SkipCsrf()
  @Post('events')
  @HttpCode(HttpStatus.ACCEPTED)
  async ingest(@Req() req: RawRequest) {
    let input: unknown = req.body;
    if (typeof input === 'string') {
      try { input = JSON.parse(input); }
      catch { throw new BadRequestException('The tracking event batch is invalid'); }
    }
    if ((!input || typeof input !== 'object') && req.rawBody) {
      try { input = JSON.parse(req.rawBody.toString('utf8')); }
      catch { throw new BadRequestException('The tracking event batch is invalid'); }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('The tracking event batch is invalid');
    const { siteId: bodySiteId, ...payload } = input as Record<string, unknown>;
    const querySiteId = typeof req.query.siteId === 'string' ? req.query.siteId : undefined;
    const siteId = typeof bodySiteId === 'string' ? bodySiteId : querySiteId;
    if (typeof siteId !== 'string' || !/^[0-9a-f-]{36}$/i.test(siteId)) throw new BadRequestException('A valid tracking site ID is required');
    const batch = plainToInstance(TrackingBatchDto, payload);
    const errors = await validate(batch, { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
    if (errors.length) throw new BadRequestException('The tracking event batch does not match the required schema');
    const header = (name: string) => { const value = req.headers[name]; return Array.isArray(value) ? value[0] : value; };
    return this.websites.ingest(siteId, batch, {
      origin: header('origin'),
      userAgent: header('user-agent'),
      ip: req.ip ?? '',
      dnt: header('dnt'),
      country: header('cf-ipcountry')?.toUpperCase(),
    });
  }
}
