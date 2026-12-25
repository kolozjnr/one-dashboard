import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CouponType, Prisma, type Coupon } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { AuditService } from '../audit/audit.service';
import { TenantAccessService } from '../permissions/tenant-access.service';
import { serializeCoupon } from './billing.util';
import type { CouponRedemptionQueryDto, CreateCouponDto, ListCouponsDto, UpdateCouponDto } from './coupons.dto';

type Actor = AuthenticatedRequest['user'];

/** The platform-relevant subset of a coupon, used to validate every create/update. */
export interface CouponShape {
  type: CouponType;
  percentOff?: number | null;
  amountOff?: number | null;
  currency?: string | null;
  maxRedemptions?: number | null;
  startsAt?: Date | null;
  expiresAt?: Date | null;
}

function invalid(field: string, message: string): never {
  throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'The coupon could not be validated', details: [{ field, message }] });
}

/**
 * Coupon rules shared by create and update: a percentage coupon carries only
 * `percentOff` (0-100], a fixed-amount coupon carries only `amountOff` plus a currency,
 * the window must be ordered, and a redemption cap is a positive integer when set.
 */
export function assertCouponShape(shape: CouponShape): void {
  if (shape.type === CouponType.PERCENTAGE) {
    if (shape.percentOff === null || shape.percentOff === undefined || !Number.isFinite(shape.percentOff) || shape.percentOff <= 0 || shape.percentOff > 100) {
      invalid('percentOff', 'percentage coupons require percentOff greater than 0 and at most 100');
    }
    if (shape.amountOff !== null && shape.amountOff !== undefined) invalid('amountOff', 'percentage coupons cannot carry a fixed amount');
  } else {
    if (shape.amountOff === null || shape.amountOff === undefined || !Number.isFinite(shape.amountOff) || shape.amountOff <= 0) {
      invalid('amountOff', 'fixed-amount coupons require amountOff greater than 0');
    }
    if (!shape.currency || !/^[A-Z]{3}$/.test(shape.currency)) invalid('currency', 'fixed-amount coupons require a 3-letter currency');
    if (shape.percentOff !== null && shape.percentOff !== undefined) invalid('percentOff', 'fixed-amount coupons cannot carry a percentage');
  }
  if (shape.maxRedemptions !== null && shape.maxRedemptions !== undefined) {
    if (!Number.isInteger(shape.maxRedemptions) || shape.maxRedemptions < 1) invalid('maxRedemptions', 'maxRedemptions must be a positive integer when set');
  }
  if (shape.startsAt && shape.expiresAt && shape.expiresAt.getTime() <= shape.startsAt.getTime()) {
    invalid('expiresAt', 'expiresAt must be after startsAt');
  }
}

// Platform coupon administration. Coupons are money-affecting records: every mutation
// requires `admin.coupons.manage`, re-checked here, and is written to AuditLog in the
// same transaction. Redemption counters are owned by the payment pipeline — this service
// only reads them.
@Injectable()
export class CouponsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, query: ListCouponsDto) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.view');
    const now = new Date();
    const where: Prisma.CouponWhereInput = {
      ...(query.q ? { code: { contains: query.q.trim().toUpperCase(), mode: 'insensitive' } } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(query.active === undefined ? {} : { isActive: query.active }),
    };
    const skip = (query.page - 1) * query.limit;
    const [rows, total, active, expired, redemptionTotals] = await Promise.all([
      this.prisma.coupon.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: query.limit }),
      this.prisma.coupon.count({ where }),
      this.prisma.coupon.count({ where: { isActive: true, AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] } }),
      this.prisma.coupon.count({ where: { expiresAt: { lte: now } } }),
      this.prisma.coupon.aggregate({ _sum: { redemptionCount: true } }),
    ]);
    return {
      items: rows.map(serializeCoupon),
      total,
      page: query.page,
      limit: query.limit,
      counts: {
        total: await this.prisma.coupon.count(),
        active,
        expired,
        redemptions: redemptionTotals._sum.redemptionCount ?? 0,
      },
    };
  }

  async create(actor: Actor, input: CreateCouponDto) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.manage');
    const shape: CouponShape = {
      type: input.type,
      percentOff: input.percentOff ?? null,
      amountOff: input.amountOff ?? null,
      currency: input.currency ?? null,
      maxRedemptions: input.maxRedemptions ?? null,
      startsAt: input.startsAt ? new Date(input.startsAt) : null,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    };
    assertCouponShape(shape);
    const code = input.code.trim().toUpperCase();
    const existing = await this.prisma.coupon.findUnique({ where: { code }, select: { id: true } });
    if (existing) throw new ConflictException({ code: 'COUPON_CODE_TAKEN', message: 'A coupon with this code already exists', details: [] });
    const coupon = await this.prisma.$transaction(async (tx) => {
      const row = await tx.coupon.create({
        data: {
          code,
          type: shape.type,
          percentOff: shape.type === CouponType.PERCENTAGE ? shape.percentOff : null,
          amountOff: shape.type === CouponType.FIXED_AMOUNT ? shape.amountOff : null,
          currency: shape.type === CouponType.FIXED_AMOUNT ? shape.currency : null,
          maxRedemptions: shape.maxRedemptions ?? null,
          startsAt: shape.startsAt ?? null,
          expiresAt: shape.expiresAt ?? null,
          isActive: input.isActive ?? true,
        },
      });
      await this.audit.record({ actorId: actor!.userId, action: 'coupon.created', targetType: 'coupon', targetId: row.id, metadata: { code, type: row.type, isActive: row.isActive } }, tx);
      return row;
    });
    return serializeCoupon(coupon);
  }

  async update(actor: Actor, couponId: string, input: UpdateCouponDto) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.manage');
    const existing = await this.prisma.coupon.findUnique({ where: { id: couponId } });
    if (!existing) throw new NotFoundException('Coupon not found');
    const type = input.type ?? existing.type;
    const shape: CouponShape = {
      type,
      percentOff: (input.percentOff ?? Number(existing.percentOff ?? 0)) || null,
      amountOff: (input.amountOff ?? Number(existing.amountOff ?? 0)) || null,
      currency: input.currency ?? existing.currency,
      maxRedemptions: input.maxRedemptions ?? existing.maxRedemptions,
      startsAt: input.startsAt ? new Date(input.startsAt) : existing.startsAt,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : existing.expiresAt,
    };
    // Changing the type discards the value that belongs to the other type; the caller
    // must send the value the new type requires.
    if (input.type && input.type !== existing.type) {
      if (type === CouponType.PERCENTAGE) shape.amountOff = null;
      else shape.percentOff = null;
    }
    assertCouponShape(shape);
    const code = input.code?.trim().toUpperCase();
    if (code && code !== existing.code) {
      const conflict = await this.prisma.coupon.findUnique({ where: { code }, select: { id: true } });
      if (conflict) throw new ConflictException({ code: 'COUPON_CODE_TAKEN', message: 'A coupon with this code already exists', details: [] });
    }
    const coupon = await this.prisma.$transaction(async (tx) => {
      const row = await tx.coupon.update({
        where: { id: couponId },
        data: {
          ...(code ? { code } : {}),
          type: shape.type,
          percentOff: shape.type === CouponType.PERCENTAGE ? shape.percentOff : null,
          amountOff: shape.type === CouponType.FIXED_AMOUNT ? shape.amountOff : null,
          currency: shape.type === CouponType.FIXED_AMOUNT ? shape.currency : null,
          ...(input.maxRedemptions !== undefined ? { maxRedemptions: input.maxRedemptions } : {}),
          ...(input.startsAt !== undefined ? { startsAt: new Date(input.startsAt) } : {}),
          ...(input.expiresAt !== undefined ? { expiresAt: new Date(input.expiresAt) } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await this.audit.record({ actorId: actor!.userId, action: 'coupon.updated', targetType: 'coupon', targetId: row.id, metadata: { code: row.code, fields: Object.keys(input) } }, tx);
      return row;
    });
    return serializeCoupon(coupon);
  }

  async setActive(actor: Actor, couponId: string, isActive: boolean) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.manage');
    const existing = await this.prisma.coupon.findUnique({ where: { id: couponId } });
    if (!existing) throw new NotFoundException('Coupon not found');
    if (existing.isActive === isActive) return serializeCoupon(existing);
    const coupon = await this.prisma.$transaction(async (tx) => {
      const row = await tx.coupon.update({ where: { id: couponId }, data: { isActive } });
      await this.audit.record({ actorId: actor!.userId, action: isActive ? 'coupon.enabled' : 'coupon.disabled', targetType: 'coupon', targetId: row.id, metadata: { code: row.code } }, tx);
      return row;
    });
    return serializeCoupon(coupon);
  }

  /**
   * Delete/archive. A coupon that was never redeemed is deleted outright. Once a
   * redemption exists the row is financial history, so it is archived (disabled) instead
   * of being removed; the redemption rows stay queryable.
   */
  async remove(actor: Actor, couponId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.manage');
    const existing = await this.prisma.coupon.findUnique({ where: { id: couponId }, include: { _count: { select: { redemptions: true } } } });
    if (!existing) throw new NotFoundException('Coupon not found');
    if (existing._count.redemptions > 0) {
      const row = await this.prisma.$transaction(async (tx) => {
        const archived = await tx.coupon.update({ where: { id: couponId }, data: { isActive: false } });
        await this.audit.record({ actorId: actor!.userId, action: 'coupon.archived', targetType: 'coupon', targetId: couponId, metadata: { code: existing.code, redemptions: existing._count.redemptions } }, tx);
        return archived;
      });
      return { archived: true, deleted: false, coupon: serializeCoupon(row) };
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.coupon.delete({ where: { id: couponId } });
      await this.audit.record({ actorId: actor!.userId, action: 'coupon.deleted', targetType: 'coupon', targetId: couponId, metadata: { code: existing.code } }, tx);
    });
    return { archived: false, deleted: true };
  }

  async redemptions(actor: Actor, couponId: string, query: CouponRedemptionQueryDto) {
    await this.access.requireAdminPermission(actor!, 'admin.coupons.view');
    const coupon = await this.prisma.coupon.findUnique({ where: { id: couponId }, select: { id: true, code: true } });
    if (!coupon) throw new NotFoundException('Coupon not found');
    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await Promise.all([
      this.prisma.couponRedemption.findMany({
        where: { couponId },
        include: {
          workspace: { select: { id: true, name: true, owner: { select: { email: true } } } },
          payment: { select: { id: true, reference: true, amount: true, currency: true, status: true } },
        },
        orderBy: { redeemedAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.couponRedemption.count({ where: { couponId } }),
    ]);
    return {
      coupon,
      items: rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspaceId,
        workspaceName: row.workspace.name,
        ownerEmail: row.workspace.owner.email,
        paymentId: row.paymentId,
        payment: row.payment ? { ...row.payment, amount: Number(row.payment.amount) } : null,
        redeemedAt: row.redeemedAt,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }
}
