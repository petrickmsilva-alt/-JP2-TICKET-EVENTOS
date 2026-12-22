import type { Coupon } from '@jp2/database';
import { safeInteger, iso } from '../common/domain';

export function presentCoupon(coupon: Coupon): Record<string, unknown> {
  return {
    id: coupon.id,
    code: coupon.code,
    description: coupon.description,
    discountType: coupon.discountType,
    discountValue: safeInteger(coupon.discountValue),
    organizerId: coupon.organizerId,
    startsAt: iso(coupon.startsAt),
    endsAt: iso(coupon.endsAt),
    maxUses: coupon.maxUses,
    currentUses: coupon.currentUses,
    active: coupon.active,
    createdAt: iso(coupon.createdAt),
    updatedAt: iso(coupon.updatedAt),
    version: coupon.version,
  };
}
