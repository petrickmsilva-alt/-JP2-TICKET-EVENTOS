import { z } from 'zod';

export const couponCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]([A-Z0-9_-]{2,63})$/u, 'Use uppercase letters, numbers, hyphens and underscores (min. 3 characters)')
  .max(64);

export const createCouponSchema = z.object({
  code: couponCodeSchema,
  description: z.string().trim().min(1).max(500).optional(),
  discountType: z.enum(['PERCENTAGE', 'FIXED_AMOUNT']),
  discountValue: z.number().int().min(1).max(100_000_000),
  organizerId: z.string().uuid().optional(),
  startsAt: z.string().datetime({ offset: true }).optional(),
  endsAt: z.string().datetime({ offset: true }).optional(),
  maxUses: z.number().int().min(1).max(1_000_000).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.discountType === 'PERCENTAGE' && value.discountValue > 100) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['discountValue'], message: 'Percentage discounts are at most 100' });
  }
  if (value.startsAt && value.endsAt && value.endsAt <= value.startsAt) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endsAt'], message: 'The end must be after the start' });
  }
});

export const couponLifecycleSchema = z.object({
  version: z.number().int().min(1),
}).strict();

export const couponListQuerySchema = z.object({
  organizerId: z.string().uuid().optional(),
  active: z.enum(['true', 'false']).optional().transform((value) => (value === undefined ? undefined : value === 'true')),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export type CreateCouponInput = z.infer<typeof createCouponSchema>;
export type CouponListQuery = z.infer<typeof couponListQuerySchema>;
export type CouponLifecycleInput = z.infer<typeof couponLifecycleSchema>;

/** JSON response contracts shared by the API presenter and the web client. */
export interface CouponView {
  id: string;
  code: string;
  description: string | null;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  discountValue: number;
  organizerId: string | null;
  startsAt: string;
  endsAt: string | null;
  maxUses: number | null;
  currentUses: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface CouponListResponse {
  items: CouponView[];
}

export interface CouponMutationResponse {
  coupon: CouponView;
}
