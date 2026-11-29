import { ZP_PAYMENT_STATUS } from '@zp-hcp/server';

/** What the Worker records for a payment. `paid` and `failed` are final; `unconfirmed` means ZenPay did not answer in time. */
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'unconfirmed';

/** The outcome of one ZenPay answer: a final status, or `pending` when ZenPay says the payment is still in progress (or says something this template does not know). */
export type Outcome = 'paid' | 'failed' | 'pending';

/**
 * Maps the numeric `paymentStatus` of a callback.
 * Source: `ZP_PAYMENT_STATUS` in `@zp-hcp/server` and the callback payload reference in the ZenPay docs (hosted checkout, callbacks):
 * 3 Successful; 1 Error, 4 Failed and 5 Cancelled end without a payment; 0 Pending and 7 InProgress are not final.
 * 6 Suppressed is documented as a value but not as final, so it stays pending, like a missing status.
 */
export function outcomeFromCallback(paymentStatus: number | undefined): Outcome {
  switch (paymentStatus) {
    case ZP_PAYMENT_STATUS.Successful:
      return 'paid';
    case ZP_PAYMENT_STATUS.Error:
    case ZP_PAYMENT_STATUS.Failed:
    case ZP_PAYMENT_STATUS.Cancelled:
      return 'failed';
    default:
      return 'pending';
  }
}

/**
 * Maps the text `paymentStatus` of the REST lookup (`GET /v2/payments/uniqueId/{id}`).
 * Source: the `PaymentResponse` schema and the status table of the ZenPay Payments API skill: Successful (and its Refunded and Recalled forms,
 * written with or without a space before the bracket) is paid; Failed, Cancelled and Error end without a payment; Pending, Submitted,
 * InProgress, Pending 3DS check, Suppressed and anything else stay pending.
 */
export function outcomeFromLookup(paymentStatus: string): Outcome {
  const text = paymentStatus.replace(/\s/g, '').toLowerCase();
  if (text.startsWith('successful')) return 'paid';
  if (text === 'failed' || text === 'cancelled' || text === 'error') return 'failed';
  return 'pending';
}
