import { z } from 'zod'
import type { OrderStatus, PaymentMethod } from './types'

export const ORDER_STATUSES = [
  'AUTHORIZED',
  'CANCELED',
  'CAPTURED',
  'EXPIRED',
  'PARTIALLY_CAPTURED',
] as const

export const ORDER_STATUS_MAP: Record<OrderStatus, string> = {
  AUTHORIZED: 'Authorized',
  CANCELED: 'Canceled',
  CAPTURED: 'Captured',
  EXPIRED: 'Expired',
  PARTIALLY_CAPTURED: 'Partially captured',
}

export const PAYMENT_METHODS = [
  'CREDIT_CARD',
  'PAYPAL',
  'APPLE_PAY',
  'GOOGLE_PAY',
] as const

export const PAYMENT_METHOD_MAP: Record<PaymentMethod, string> = {
  CREDIT_CARD: 'Credit card',
  PAYPAL: 'PayPal',
  APPLE_PAY: 'Apple Pay',
  GOOGLE_PAY: 'Google Pay',
}

export const orderSchema = z.object({
  id: z.string(),
  status: z.enum(ORDER_STATUSES),
  paymentMethod: z.enum(PAYMENT_METHODS),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
})

export const ordersSearchSchema = z.object({
  status: z.enum(ORDER_STATUSES).optional().catch(undefined),
  paymentMethod: z.enum(PAYMENT_METHODS).optional().catch(undefined),
  from: z.string().optional().catch(undefined),
  to: z.string().optional().catch(undefined),
})
