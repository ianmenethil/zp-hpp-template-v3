/** The payment methods and plugin options every launch carries. Change them here. */
export const PAYMENT_OPTIONS = {
  allowBankAcOneOffPayment: false,
  allowPayIdOneOffPayment: false,
  allowApplePayOneOffPayment: true,
  allowUnionPayOneOffPayment: true,
  allowAliPayPlusOneOffPayment: true,
  allowCardOneOffPayment: true,
  allowCardTokenisePayment: false,
  allowWeChatOneOffPayment: true,
  allowGooglePayOneOffPayment: true,
} satisfies Record<string, boolean>;

export type PaymentOptions = typeof PAYMENT_OPTIONS;
