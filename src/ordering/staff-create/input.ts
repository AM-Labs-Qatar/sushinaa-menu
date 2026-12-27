import { z } from "zod";
import { branchId } from "@/ordering/contracts";
import {
  normalizePhone,
  selectionSchema,
} from "@/ordering/checkout/validation";

const optionalText = (max: number) => z.string().trim().max(max).default("");
const option = z.string().min(1).max(100);

/**
 * Optional staff-punch phone: blank stores "".
 * When given, it must be a Qatar mobile (8 digits starting 3/5/6/7),
 * normalized to 974… like customer checkout.
 */
export const staffPhone = z
  .string()
  .max(30)
  .default("")
  .transform(normalizePhone)
  .pipe(z.string().regex(/^$|^974[3567]\d{7}$/));

/** Staff punch body — plate free text, optional customer phone; no customer name/vehicle in v1. */
export const staffCreateBody = z
  .object({
    branchId,
    plate: z.string().trim().min(1).max(32),
    phone: staffPhone,
    instructions: optionalText(400),
    /** Optional POS coupon code, validated against the coupon table at punch time. */
    couponCode: z.string().trim().max(32).default(""),
    idempotencyKey: z.string().regex(/^[a-zA-Z0-9-]{16,80}$/),
    lines: z
      .array(
        z
          .object({
            dishId: option,
            selection: selectionSchema,
            quantity: z.number().int().min(1).max(20),
            note: optionalText(400),
            expectedUnitMinor: z.number().int().min(0),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export type StaffCreateInput = z.infer<typeof staffCreateBody>;
