import { DurableObject } from 'cloudflare:workers';
import type { Outcome, PaymentStatus } from './lib/payment-status';
import { RETENTION_SECONDS } from './lib/retention';
import { lookupPayment } from './lib/zenpay-lookup';

/** The safe fields of ZenPay's redirect that the shopper's browser reports. Shown for comparison only; never used to decide a status. */
interface ReportedFields {
  MerchantUniquePaymentId?: string;
  PaymentReference?: string;
  PaymentStatus?: string;
  PaymentStatusString?: string;
  BaseAmount?: string;
}

/** What identifies a payment. Both values come from the signed token, never from the browser's body. */
export interface PaymentRef {
  mupid: string;
  amount: number;
}

interface PaymentRecord extends PaymentRef {
  created: number;
  status: PaymentStatus;
  source: 'callback' | 'lookup' | null;
  paymentReference: string | null;
  returnedAt: number | null;
  /** Whether the shopper's browser has reported its return; the first report is the only one kept. */
  returnRecorded: boolean;
  lookupRan: boolean;
  reported: ReportedFields | null;
}

/** What the status route tells the result page. */
export interface PaymentView {
  status: PaymentStatus;
  source: PaymentRecord['source'];
  paymentReference: string | null;
  amount: number;
  reported: ReportedFields | null;
}

const KEEP_MS = RETENTION_SECONDS * 1000;
const LOOKUP_AFTER_MS = 15_000;
const UNCONFIRMED_AFTER_MS = 60_000;

const isFinal = (status: PaymentStatus) => status === 'paid' || status === 'failed';
const view = ({ status, source, paymentReference, amount, reported }: PaymentRecord): PaymentView => ({
  status,
  source,
  paymentReference,
  amount,
  reported,
});

/**
 * One payment, addressed by name: its payment ID. SQLite-backed, so it works on the Workers Free plan. The record is deleted by an alarm
 * seven days after it was created. Every method takes `now` (milliseconds) from the caller, so the 15 second and 60 second rules are
 * decided by the Worker's clock and can be tested without waiting.
 *
 * Every method creates the record when it is missing, from the amount in the signed token. A callback or a return for a payment whose
 * checkout record has gone is therefore still recorded, and `create` is just the first of them.
 */
export class Payment extends DurableObject<CloudflareBindings> {
  private async load(payment: PaymentRef, now: number): Promise<PaymentRecord> {
    const existing = await this.ctx.storage.get<PaymentRecord>('record');
    if (existing) return existing;
    const record: PaymentRecord = {
      ...payment,
      created: now,
      status: 'pending',
      source: null,
      paymentReference: null,
      returnedAt: null,
      returnRecorded: false,
      lookupRan: false,
      reported: null,
    };
    await this.ctx.storage.put('record', record);
    await this.ctx.storage.setAlarm(now + KEEP_MS);
    return record;
  }

  /** Called by checkout after the launch is made: records the payment as pending. */
  async create(payment: PaymentRef, now: number): Promise<PaymentView> {
    return view(await this.load(payment, now));
  }

  /**
   * Called by a callback that passed both the token check and the validationCode check. A final status never changes again, so a
   * repeat callback is ignored; a pending callback changes nothing. `unconfirmed` is not final, so a late callback still sets it.
   */
  async settle(payment: PaymentRef, outcome: Outcome, paymentReference: string, now: number): Promise<PaymentView> {
    const record = await this.load(payment, now);
    if (outcome === 'pending' || isFinal(record.status)) return view(record);
    Object.assign(record, { status: outcome, source: 'callback', paymentReference });
    await this.ctx.storage.put('record', record);
    console.log(`payment ${payment.mupid} ${outcome} from callback`);
    return view(record);
  }

  /**
   * Called when the shopper returns: stores what the browser reported and the return time. It works once; a second call changes nothing
   * and returns `null`.
   */
  async markReturned(payment: PaymentRef, reported: ReportedFields, now: number): Promise<PaymentView | null> {
    const record = await this.load(payment, now);
    if (record.returnRecorded) return null;
    record.returnRecorded = true;
    record.returnedAt ??= now;
    record.reported = Object.fromEntries(Object.entries(reported).filter(([, value]) => value));
    await this.ctx.storage.put('record', record);
    return view(record);
  }

  /**
   * Called every 2 seconds by the result page. A recorded callback is returned as it is. A pending payment 15 seconds after the shopper
   * returned gets one ZenPay lookup, and 60 seconds after it becomes `unconfirmed`. Asking before any return counts as the return.
   */
  async poll(payment: PaymentRef, now: number): Promise<PaymentView> {
    let record = await this.load(payment, now);
    if (record.status !== 'pending') return view(record);
    record.returnedAt ??= now;
    const waited = now - record.returnedAt;
    if (waited >= LOOKUP_AFTER_MS && !record.lookupRan) {
      // Saved before the request: a DO answers other requests while it waits for ZenPay, and the lookup must run once.
      record.lookupRan = true;
      await this.ctx.storage.put('record', record);
      const found = await lookupPayment(this.env, payment);
      record = (await this.ctx.storage.get<PaymentRecord>('record')) ?? record;
      if (!found) {
        console.log('lookup found nothing');
      } else if (!found.matches) {
        console.warn(`lookup refused: payment ${payment.mupid} does not match what ZenPay holds`);
      } else {
        console.log(`lookup used: payment ${payment.mupid} status ${found.paymentStatus}`);
        if (found.outcome !== 'pending' && record.status === 'pending') {
          Object.assign(record, { status: found.outcome, source: 'lookup', paymentReference: found.paymentReference });
          console.log(`payment ${payment.mupid} ${found.outcome} from lookup`);
        }
      }
    }
    if (record.status === 'pending' && waited >= UNCONFIRMED_AFTER_MS) {
      record.status = 'unconfirmed';
      console.warn(`payment ${payment.mupid} unconfirmed after ${Math.round(waited / 1000)} seconds`);
    }
    await this.ctx.storage.put('record', record);
    return view(record);
  }

  /** Deletes the record seven days after it was created. */
  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
