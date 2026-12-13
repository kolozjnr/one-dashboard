import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { createHmac } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { RedisClientService } from '../../infrastructure/redis/redis-client.service';
import { EntitlementsService } from '../billing/entitlements.service';
import type { TrackingBatchDto, TrackingEventDto, CreateWebsiteDto, UpdateWebsiteDto, WebsiteAnalyticsQueryDto } from './websites.dto';
import type { WebsiteEventRow } from './website-events.processor';

const DEFAULT_SETTINGS = { consentRequired: true, respectDnt: true, collectGeography: false, allowedEvents: [] as string[] };
const REPORTS = ['overview', 'visitors', 'sessions', 'page-views', 'top-pages', 'traffic-sources', 'devices', 'browsers', 'geography', 'events', 'conversions', 'visitor-journeys', 'realtime'];
const DENIED_PROPERTY_KEYS = /email|phone|name|address|password|token|cookie|ip|user.?id/i;

function normalizeDomain(input: string): string {
  const raw = input.trim();
  let url: URL;
  try { url = new URL(raw.includes('://') ? raw : `https://${raw}`); }
  catch { throw new BadRequestException('Enter a valid website domain'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new BadRequestException('Enter a domain only, without a path or credentials');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname.length > 253 || (!hostname.includes('.') && hostname !== 'localhost')) throw new BadRequestException('Enter a valid website domain');
  return hostname;
}

function settingsOf(value: Prisma.JsonValue | null): { consentRequired: boolean; respectDnt: boolean; collectGeography: boolean; allowedEvents: string[]; allowedDomains: string[] } {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    consentRequired: typeof input.consentRequired === 'boolean' ? input.consentRequired : DEFAULT_SETTINGS.consentRequired,
    respectDnt: typeof input.respectDnt === 'boolean' ? input.respectDnt : DEFAULT_SETTINGS.respectDnt,
    collectGeography: typeof input.collectGeography === 'boolean' ? input.collectGeography : DEFAULT_SETTINGS.collectGeography,
    allowedEvents: Array.isArray(input.allowedEvents) ? input.allowedEvents.filter((item): item is string => typeof item === 'string') : [],
    allowedDomains: Array.isArray(input.allowedDomains) ? input.allowedDomains.filter((item): item is string => typeof item === 'string') : [],
  };
}

function classifyAgent(ua: string) {
  const deviceCategory = /tablet|ipad/i.test(ua) ? 'tablet' : /mobile|iphone|android/i.test(ua) ? 'mobile' : 'desktop';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) && !/Chrome\//.test(ua) ? 'Safari' : 'Other';
  const operatingSystem = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Mac OS/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Other';
  return { deviceCategory, browser, operatingSystem };
}

function sanitizePagePath(path: string): string {
  return path
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '[redacted]')
    .slice(0, 1000);
}

@Injectable()
export class WebsitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly redis: RedisClientService,
    private readonly config: ConfigService,
    @InjectQueue('website-events') private readonly queue: Queue,
  ) {}

  async create(workspaceId: string, input: CreateWebsiteDto) {
    await this.entitlements.assertCanCreateWebsite(workspaceId);
    const domain = normalizeDomain(input.domain);
    try {
      return await this.prisma.website.create({ data: { workspaceId, name: input.name.trim(), domain, trackingSettings: { ...DEFAULT_SETTINGS, allowedDomains: [domain] } } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('This domain is already registered in the workspace');
      throw error;
    }
  }

  list(workspaceId: string) {
    return this.prisma.website.findMany({ where: { workspaceId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, siteId: true, name: true, domain: true, trackingEnabled: true, trackingSettings: true, createdAt: true, updatedAt: true, _count: { select: { events: true } } } });
  }

  async detail(workspaceId: string, websiteId: string) {
    const website = await this.findWebsite(workspaceId, websiteId);
    const [lastEvent, count] = await Promise.all([
      this.prisma.websiteEvent.findFirst({ where: { workspaceId, websiteId }, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true } }),
      this.prisma.websiteEvent.count({ where: { workspaceId, websiteId } }),
    ]);
    return { ...website, trackingSettings: settingsOf(website.trackingSettings), trackingStatus: !website.trackingEnabled ? 'DISCONNECTED' : lastEvent ? 'RECEIVING' : 'AWAITING_FIRST_EVENT', lastEventAt: lastEvent?.occurredAt.toISOString() ?? null, eventCount: count };
  }

  async update(workspaceId: string, websiteId: string, input: UpdateWebsiteDto) {
    const current = await this.findWebsite(workspaceId, websiteId);
    const settings = settingsOf(current.trackingSettings);
    const domain = input.domain === undefined ? current.domain : normalizeDomain(input.domain);
    const allowedDomains = input.domain === undefined ? settings.allowedDomains : [domain];
    const nextSettings = {
      ...settings,
      ...(input.consentRequired !== undefined ? { consentRequired: input.consentRequired } : {}),
      ...(input.respectDnt !== undefined ? { respectDnt: input.respectDnt } : {}),
      ...(input.collectGeography !== undefined ? { collectGeography: input.collectGeography } : {}),
      ...(input.allowedEvents !== undefined ? { allowedEvents: [...new Set(input.allowedEvents.map((event) => event.trim()))] } : {}),
      allowedDomains,
    };
    try {
      return await this.prisma.website.update({ where: { id: websiteId }, data: { name: input.name?.trim(), domain, trackingEnabled: input.trackingEnabled, trackingSettings: nextSettings as Prisma.InputJsonValue } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('This domain is already registered in the workspace');
      throw error;
    }
  }

  async disconnect(workspaceId: string, websiteId: string) {
    await this.findWebsite(workspaceId, websiteId);
    return this.prisma.website.update({ where: { id: websiteId }, data: { trackingEnabled: false } }).then(({ id, trackingEnabled }) => ({ id, trackingEnabled, trackingStatus: 'DISCONNECTED' }));
  }

  async snippet(workspaceId: string, websiteId: string) {
    const website = await this.findWebsite(workspaceId, websiteId);
    const sid = website.siteId;
    const endpointBase = this.config.get<string>('TRACKING_API_URL')?.trim() || `${this.config.getOrThrow<string>('APP_BASE_URL').replace(/\/$/, '')}/api/v1/tracking/events`;
    const endpoint = `${endpointBase}${endpointBase.includes('?') ? '&' : '?'}siteId=${encodeURIComponent(sid)}`;
    const code = `(function(w,d){\n  var sid=${JSON.stringify(sid)}, endpoint=${JSON.stringify(endpoint)};\n  var key='metrispot-session-'+sid, session=sessionStorage.getItem(key);\n  if(!session){session=crypto.randomUUID();sessionStorage.setItem(key,session);}\n  var queue=[];\n  function flush(){if(!queue.length)return;var batch=queue.splice(0,50);navigator.sendBeacon(endpoint,new Blob([JSON.stringify({consent:sessionStorage.getItem('metrispot-consent-'+sid)==='yes',events:batch})],{type:'text/plain'}));}\n  function send(type,name,properties){if(${settingsOf(website.trackingSettings).respectDnt ? "navigator.doNotTrack==='1'" : 'false'})return;queue.push({eventId:crypto.randomUUID(),sessionId:session,eventType:type,eventName:name||undefined,pageUrl:location.href,referrer:d.referrer||undefined,pageTitle:d.title,occurredAt:new Date().toISOString(),properties:properties||undefined});if(queue.length>=10)flush();}\n  var api={consent:function(){sessionStorage.setItem('metrispot-consent-'+sid,'yes');send('session_start');send('page_view');},track:function(name,properties){send('custom',name,properties);},conversion:function(name,properties){send('conversion',name,properties);},flush:flush};\n  w.metrisPot=api;\n  if(!${settingsOf(website.trackingSettings).consentRequired ? 'true' : 'false'}||sessionStorage.getItem('metrispot-consent-'+sid)==='yes'){send('page_view');}\n  setInterval(flush,5000);w.addEventListener('pagehide',flush);\n})(window,document);`;
    return { websiteId: website.id, siteId: sid, endpoint, snippet: `<script>\n${code}\n</script>` };
  }

  async ingest(siteId: string, batch: TrackingBatchDto, context: { origin?: string; userAgent?: string; ip: string; dnt?: string; country?: string }) {
    const website = await this.prisma.website.findFirst({ where: { siteId, deletedAt: null }, select: { id: true, workspaceId: true, domain: true, trackingEnabled: true, trackingSettings: true } });
    if (!website || !website.trackingEnabled) throw new NotFoundException('Tracking site is not active');
    const settings = settingsOf(website.trackingSettings);
    let originHost: string;
    try { originHost = context.origin ? new URL(context.origin).hostname.toLowerCase() : ''; } catch { originHost = ''; }
    const allowed = new Set([website.domain, ...(Array.isArray(settings.allowedDomains) ? settings.allowedDomains.filter((v): v is string => typeof v === 'string') : [])]);
    if (!allowed.has(originHost)) throw new ForbiddenException('This origin is not allowed to send tracking events');
    const addressHash = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(context.ip || 'unknown').digest('hex').slice(0, 24);
    try {
      const siteLimit = await this.redis.consumeRateLimit(`tracking:site:${siteId}`, 600, 60);
      const clientLimit = await this.redis.consumeRateLimit(`tracking:client:${siteId}:${addressHash}`, 120, 60);
      if (!siteLimit || !clientLimit) throw new HttpException('Tracking rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Tracking ingestion is temporarily unavailable');
    }
    if ((settings.respectDnt && context.dnt === '1') || (settings.consentRequired && batch.consent !== true)) return { accepted: 0, queued: false, reason: settings.consentRequired && batch.consent !== true ? 'CONSENT_REQUIRED' : 'DO_NOT_TRACK' };

    const ua = (context.userAgent ?? '').slice(0, 1000);
    const agent = classifyAgent(ua);
    const rows: WebsiteEventRow[] = batch.events.map((event: TrackingEventDto) => {
      if (event.eventType === 'custom' && (!event.eventName || !settings.allowedEvents.includes(event.eventName))) throw new BadRequestException('This custom event is not enabled for the website');
      let page: URL;
      try { page = new URL(event.pageUrl); } catch { throw new BadRequestException('An event contains an invalid page URL'); }
      if (!allowed.has(page.hostname.toLowerCase())) throw new ForbiddenException('An event page URL is outside the allowed website domain');
      const occurredAt = new Date(event.occurredAt);
      if (occurredAt.getTime() < Date.now() - 7 * 86_400_000 || occurredAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('An event timestamp is outside the accepted window');
      let referrerHost: string | null = null;
      if (event.referrer) { try { referrerHost = new URL(event.referrer).hostname.toLowerCase().slice(0, 253); } catch { /* Ignore invalid referrer metadata. */ } }
      const properties: Record<string, string | number | boolean> = {};
      for (const [key, value] of Object.entries(event.properties ?? {}).slice(0, 10)) {
        if (DENIED_PROPERTY_KEYS.test(key) || !/^[a-z][a-z0-9_.-]{0,39}$/i.test(key)) continue;
        if (typeof value === 'string') properties[key] = value.slice(0, 100);
        else if (typeof value === 'number' && Number.isFinite(value)) properties[key] = value;
        else if (typeof value === 'boolean') properties[key] = value;
      }
      const country = settings.collectGeography && /^[A-Z]{2}$/.test(context.country ?? '') ? context.country! : null;
      return { workspaceId: website.workspaceId, websiteId: website.id, eventId: event.eventId, sessionId: event.sessionId, visitorId: batch.consent === true ? event.visitorId ?? null : null, eventType: event.eventType, eventName: event.eventType === 'page_view' ? null : (event.eventName ?? event.eventType).slice(0, 80), pagePath: sanitizePagePath(page.pathname || '/'), pageTitle: event.pageTitle?.replace(/[\u0000-\u001f]/g, '').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]').slice(0, 300) || null, referrerHost, ...agent, countryCode: country, customProperties: Object.keys(properties).length ? properties : null, occurredAt };
    });
    try {
      const job = await this.queue.add('website.event-batch', { events: rows }, { attempts: 5, backoff: { type: 'exponential', delay: 1_000 }, removeOnComplete: { age: 86_400 }, removeOnFail: { age: 604_800 } });
      return { accepted: rows.length, queued: true, batchId: String(job.id) };
    } catch {
      throw new ServiceUnavailableException('Tracking events could not be queued. Retry shortly.');
    }
  }

  async analytics(workspaceId: string, websiteId: string, report: string, query: WebsiteAnalyticsQueryDto) {
    if (!REPORTS.includes(report)) throw new NotFoundException('Website analytics report not found');
    const website = await this.findWebsite(workspaceId, websiteId);
    const to = query.until ? new Date(query.until) : new Date();
    if (query.until && /^\d{4}-\d{2}-\d{2}$/.test(query.until)) to.setUTCHours(23, 59, 59, 999);
    const from = query.since ? new Date(query.since) : new Date(to.getTime() - 29 * 86_400_000);
    if (from > to || (to.getTime() - from.getTime()) > 366 * 86_400_000) throw new BadRequestException('Website analytics date range is invalid or too long');
    const where = { workspaceId, websiteId, occurredAt: { gte: from, lte: to } };
    const [events, sessions, visitors, pageViews, conversions] = await Promise.all([
      this.prisma.websiteEvent.count({ where }),
      this.distinctSessions(workspaceId, websiteId, from, to),
      this.distinctVisitors(workspaceId, websiteId, from, to),
      this.prisma.websiteEvent.count({ where: { ...where, eventType: 'page_view' } }),
      this.prisma.websiteEvent.count({ where: { ...where, eventType: 'conversion' } }),
    ]);
    const base = { websiteId, range: { from: from.toISOString(), to: to.toISOString() }, generatedAt: new Date().toISOString(), empty: events === 0 };
    if (report === 'overview') return { ...base, visitors, sessions, pageViews, events, conversions, trackingEnabled: website.trackingEnabled };
    if (report === 'visitors') return { ...base, total: visitors, sessions };
    if (report === 'sessions') return { ...base, total: sessions };
    if (report === 'page-views') return { ...base, total: pageViews };
    if (report === 'conversions') return { ...base, total: conversions, rate: sessions ? conversions / sessions : null };
    if (report === 'realtime') {
      const recent = await this.prisma.websiteEvent.findMany({ where: { workspaceId, websiteId, occurredAt: { gte: new Date(Date.now() - 5 * 60_000) } }, orderBy: { occurredAt: 'desc' }, take: 100, select: { eventType: true, eventName: true, pagePath: true, deviceCategory: true, countryCode: true, occurredAt: true } });
      return { ...base, activeVisitors: await this.distinctSessions(workspaceId, websiteId, new Date(Date.now() - 5 * 60_000), new Date()), events: recent };
    }
    if (report === 'visitor-journeys') {
      const rows = await this.prisma.websiteEvent.findMany({ where, orderBy: [{ sessionId: 'asc' }, { occurredAt: 'asc' }], take: 2_000, select: { sessionId: true, eventType: true, eventName: true, pagePath: true, occurredAt: true } });
      const journeys = new Map<string, typeof rows>();
      for (const row of rows) journeys.set(row.sessionId, [...(journeys.get(row.sessionId) ?? []), row]);
      return { ...base, partial: rows.length === 2_000, journeys: [...journeys.entries()].slice(-100).map(([sessionId, items]) => ({ sessionId, events: items })) };
    }
    const group = report === 'top-pages' ? 'pagePath' : report === 'traffic-sources' ? 'referrerHost' : report === 'devices' ? 'deviceCategory' : report === 'browsers' ? 'browser' : report === 'geography' ? 'countryCode' : report === 'events' ? 'eventName' : null;
    if (!group) throw new NotFoundException('Website analytics report not found');
    const grouped = group === 'pagePath' ? await this.prisma.websiteEvent.groupBy({ by: ['pagePath'], where: { ...where, eventType: 'page_view' }, _count: { _all: true }, orderBy: { _count: { pagePath: 'desc' } }, take: 50 })
      : group === 'referrerHost' ? await this.prisma.websiteEvent.groupBy({ by: ['referrerHost'], where: { ...where, referrerHost: { not: null } }, _count: { _all: true }, orderBy: { _count: { referrerHost: 'desc' } }, take: 50 })
      : group === 'deviceCategory' ? await this.prisma.websiteEvent.groupBy({ by: ['deviceCategory'], where, _count: { _all: true }, orderBy: { _count: { deviceCategory: 'desc' } } })
      : group === 'browser' ? await this.prisma.websiteEvent.groupBy({ by: ['browser'], where, _count: { _all: true }, orderBy: { _count: { browser: 'desc' } } })
      : group === 'countryCode' ? await this.prisma.websiteEvent.groupBy({ by: ['countryCode'], where: { ...where, countryCode: { not: null } }, _count: { _all: true }, orderBy: { _count: { countryCode: 'desc' } } })
      : await this.prisma.websiteEvent.groupBy({ by: ['eventType', 'eventName'], where, _count: { _all: true }, orderBy: { _count: { eventType: 'desc' } }, take: 50 });
    return { ...base, items: grouped.map((row) => ({ ...row, count: row._count._all })) };
  }

  private async findWebsite(workspaceId: string, websiteId: string) {
    const website = await this.prisma.website.findFirst({ where: { id: websiteId, workspaceId, deletedAt: null } });
    if (!website) throw new NotFoundException('Website not found');
    return website;
  }

  private async distinctSessions(workspaceId: string, websiteId: string, from: Date, to: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT COUNT(DISTINCT "sessionId") AS count FROM "WebsiteEvent" WHERE "workspaceId" = ${workspaceId}::uuid AND "websiteId" = ${websiteId}::uuid AND "occurredAt" >= ${from} AND "occurredAt" <= ${to}`);
    return Number(rows[0]?.count ?? 0);
  }

  private async distinctVisitors(workspaceId: string, websiteId: string, from: Date, to: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT COUNT(DISTINCT COALESCE("visitorId", "sessionId")) AS count FROM "WebsiteEvent" WHERE "workspaceId" = ${workspaceId}::uuid AND "websiteId" = ${websiteId}::uuid AND "occurredAt" >= ${from} AND "occurredAt" <= ${to}`);
    return Number(rows[0]?.count ?? 0);
  }
}
