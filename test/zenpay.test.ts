import { afterEach, describe, expect, test, vi } from 'vitest';
import { createCallbackToken, verifyCallbackToken } from '../src/lib/callback-token';
import { amountToCents, createFingerprint, createMupid, createTimestamp, sha3512, verifyCallback } from '../src/lib/zenpay';

// Every expected value below was produced by ZenPay's reference library (version 0.0.15) for the same inputs, then written down here, so
// these tests prove the template's own code gives the answers that library gives.

const credentials = { apiKey: 'test-api-key', username: 'test-username', password: 'test-password' };
const secret = 'test-callback-token-secret-0123456789abcdef';
const merchantUniquePaymentId = 'mupidTestPayment123456';
const timestamp = '2026-11-09T01:02:03';
const T0 = Date.UTC(2026, 10, 29, 1, 0, 0);
const payload = { mode: 0, merchantUniquePaymentId, timestamp, paymentAmount: 150.53 } as const;

afterEach(() => {
  vi.useRealTimers();
});

const setClock = (time: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(time);
};

describe('sha3512', () => {
  test('matches the standard SHA3-512 test vector for "abc"', () => {
    expect(sha3512('abc')).toBe(
      'b751850b1a57168a5693cd924b6b096e08f621827444f70d884f5d0240d2712e10e116e9192af3c91a7ec57647e3934057340b4cf408d5a56592f8274eec53f0',
    );
  });
});

describe('createMupid and createTimestamp', () => {
  test('make a URL-safe 22 character payment ID that is different each time', () => {
    const mupid = createMupid();
    expect(mupid).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(createMupid()).not.toBe(mupid);
  });

  test('make the timestamp ZenPay expects: UTC, no milliseconds, no Z', () => {
    setClock(Date.UTC(2026, 10, 9, 1, 2, 3, 456));
    expect(createTimestamp()).toBe(timestamp);
  });
});

describe('amountToCents', () => {
  test.each([
    [150.53, '15053'],
    [1, '100'],
    [0.29, '29'],
    [19.99, '1999'],
    ['0.1', '10'],
  ])('turns %s into %s cents', (amount, cents) => {
    expect(amountToCents(amount)).toBe(cents);
  });

  test.each([1.005, -1, 'abc', '1e2'])('refuses %s', (amount) => {
    expect(() => amountToCents(amount)).toThrow(RangeError);
  });
});

describe('createFingerprint', () => {
  test.each([
    [1, '5884e6e81d9f36d3bd4e4877fb99e9ebc21c8939c6851620b7abaa5e35a0cc1174f66ce5503b5500459879a3eaeb41bb928af39c7048a3b0c8d35637e9b46a87'],
    [
      100,
      '7a530899b3a778574a798b36ca3e981ef8297459f78ca2dbc1cfca3bcd281d11c2624aa0cad56a8701de2df79c1043368aaf1b8cf2bab3d6fbc8605e13e32be8',
    ],
    [
      150.53,
      'd6541662109a4d1bc60fe105beac1943b8d01147b6344f6e6a05af9eeecafc047175a47c63fdac0f61b7af0665ec7d3613399b1e9ee32cf88ee99de340989a06',
    ],
    [
      0.29,
      'fdb5ae33c9b495bc393ff48ba1ac5278eaf2271a1d32158d9afc16bef626ab98da0555afd2e97d7b15b6e1643062d307fe80b01ee5fcb1342744415dc750d33a',
    ],
    [
      19.99,
      '962ba243c979a5417c0d8806727b8b92879ead269ed6ed0dcf80d15a61fdb99c4fcc04845057890fcb2dd18544862bf5664f72af6dcd9272fdd0ecd43960e941',
    ],
    [
      1234.56,
      '01222bdacb3de5acbdbd2261f21052346c752fa595a3d2e733730b7abae1bc7c790c5c72a829695241de542b02063fba1ffb65e852c77076f3da2dfaa50a531b',
    ],
    [
      0.1,
      'd4e3dc5e9880f468dedec949182d90daa34412f4865db472a09f92d92af4a2b2affc3df47be4d8ee4a0690d20a02f117349a3e0568aafba247543e94a116ab61',
    ],
  ])("gives the library's fingerprint for %s dollars", (paymentAmount, fingerprint) => {
    expect(createFingerprint({ ...credentials, paymentAmount, merchantUniquePaymentId, timestamp })).toBe(fingerprint);
  });

  test('refuses an amount of zero, a short credential and a badly formed timestamp', () => {
    expect(() => createFingerprint({ ...credentials, paymentAmount: 0, merchantUniquePaymentId, timestamp })).toThrow(
      'paymentAmount must be greater than 0',
    );
    expect(() => createFingerprint({ ...credentials, apiKey: 'abc', paymentAmount: 1, merchantUniquePaymentId, timestamp })).toThrow(
      'apiKey must be at least 5 characters',
    );
    expect(() => createFingerprint({ ...credentials, paymentAmount: 1, merchantUniquePaymentId, timestamp: '2026-11-09' })).toThrow(
      'timestamp must be in',
    );
  });
});

describe('callback token', () => {
  const tokenExp =
    'eyJtIjowLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiYSI6MTUwLjUzLCJpYXQiOjE3OTU5MTQwMDAsImV4cCI6MTc5NTkxNzYwMH026e0e2c93266fcb08d8a59bc876babec';
  const tokenNoExp =
    'eyJtIjowLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiYSI6MTUwLjUzLCJpYXQiOjE3OTU5MTQwMDB96737201726dcce2f39b2998148ff3d81';
  const tokenNoAmount =
    'eyJtIjowLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiaWF0IjoxNzk1OTE0MDAwfQce486e9beef238d180342c88e25ea882';

  test("is byte for byte the library's token, with and without an expiry and without an amount", () => {
    setClock(T0);
    expect(createCallbackToken(payload, secret, { expiresInSeconds: 3600 })).toBe(tokenExp);
    expect(createCallbackToken(payload, secret)).toBe(tokenNoExp);
    expect(createCallbackToken({ mode: 0, merchantUniquePaymentId, timestamp }, secret)).toBe(tokenNoAmount);
  });

  test("verifies the library's tokens and returns what they carry", () => {
    setClock(T0);
    expect(verifyCallbackToken(tokenExp, secret)).toEqual({
      ok: true,
      payload: {
        mode: 0,
        merchantUniquePaymentId: 'mupidTestPayment123456',
        timestamp: '2026-11-09T01:02:03',
        paymentAmount: 150.53,
        iat: 1795914000,
        exp: 1795917600,
      },
    });
    expect(verifyCallbackToken(tokenNoExp, secret)).toEqual({
      ok: true,
      payload: {
        mode: 0,
        merchantUniquePaymentId: 'mupidTestPayment123456',
        timestamp: '2026-11-09T01:02:03',
        paymentAmount: 150.53,
        iat: 1795914000,
      },
    });
    expect(verifyCallbackToken(tokenNoAmount, secret)).toEqual({
      ok: true,
      payload: {
        mode: 0,
        merchantUniquePaymentId: 'mupidTestPayment123456',
        timestamp: '2026-11-09T01:02:03',
        iat: 1795914000,
      },
    });
  });

  test('refuses a changed signature, another secret, a short text and an expired token', () => {
    setClock(T0);
    const changed = `${tokenExp.slice(0, -1)}${tokenExp.endsWith('0') ? '1' : '0'}`;
    expect(verifyCallbackToken(changed, secret)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(verifyCallbackToken(tokenExp, 'another-callback-token-secret-0123456789abc')).toEqual({ ok: false, reason: 'bad-signature' });
    expect(verifyCallbackToken('abc', secret)).toEqual({ ok: false, reason: 'malformed' });
    setClock(T0 + 3601 * 1000);
    expect(verifyCallbackToken(tokenExp, secret)).toEqual({ ok: false, reason: 'expired' });
  });

  test.each([
    [
      1,
      'eyJtIjoxLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiYSI6MTUwLjUzLCJpYXQiOjE3OTU5MTQwMDAsImV4cCI6MTc5NTkxNzYwMH0edad3759973ba650c05bcf8ebbace405',
    ],
    [
      2,
      'eyJtIjoyLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiYSI6MTUwLjUzLCJpYXQiOjE3OTU5MTQwMDAsImV4cCI6MTc5NTkxNzYwMH0e8167f49d003b9212724a7c8333bc974',
    ],
    [
      3,
      'eyJtIjozLCJ1IjoibXVwaWRUZXN0UGF5bWVudDEyMzQ1NiIsInQiOiIyMDI2LTExLTA5VDAxOjAyOjAzIiwiYSI6MTUwLjUzLCJpYXQiOjE3OTU5MTQwMDAsImV4cCI6MTc5NTkxNzYwMH08f927d495531598b1975cd0c431277ad',
    ],
  ] as const)('handles a token for mode %s byte for byte as the library does', (mode, token) => {
    setClock(T0);
    expect(createCallbackToken({ ...payload, mode }, secret, { expiresInSeconds: 3600 })).toBe(token);
    expect(verifyCallbackToken(token, secret)).toEqual({
      ok: true,
      payload: { mode, merchantUniquePaymentId, timestamp, paymentAmount: 150.53, iat: 1795914000, exp: 1795917600 },
    });
  });

  test('refuses to make a token for a mode the plugin does not have', () => {
    expect(() => createCallbackToken({ ...payload, mode: 4 as never }, secret)).toThrow(TypeError);
  });

  test('refuses a secret shorter than 32 bytes', () => {
    expect(() => createCallbackToken(payload, 'short')).toThrow(RangeError);
    expect(() => verifyCallbackToken(tokenExp, 'short')).toThrow(RangeError);
  });
});

describe('verifyCallback', () => {
  const validationCode =
    'd50fb75031adf96c8383f5cb62412e09fd04381032bb79a6facb915db59463a235dd95f556250f48ffd6f81f868adedfaabeaf710e12e810517042561b377475';
  const paymentReference = 'PR-1001';
  const context = { ...credentials, paymentAmount: 150.53, merchantUniquePaymentId };
  const body = (extra: Record<string, unknown> = {}, response: Record<string, unknown> = {}) => ({
    validationCode,
    response: { merchantUniquePaymentId, paymentReference, paymentStatus: 3, ...response },
    ...extra,
  });
  const flip = validationCode.endsWith('0') ? '1' : '0';
  const valid = { isValid: true, response: { paymentStatus: 3, paymentReference } } as const;

  // The library's answers for the same bodies; its messages are kept word for word.
  const library = {
    valid: { isValid: true },
    upper: { isValid: true },
    wrongCode: { isValid: false, message: 'validationCode does not match the computed hash' },
    shortCode: { isValid: false, message: 'validationCode must be a 128-character hex string' },
    noCode: { isValid: false, message: 'callback body carries no validationCode - nothing to verify' },
    noReference: { isValid: false, message: 'malformed callback body' },
    emptyReference: { isValid: false, message: 'reference must not be empty' },
    notObject: { isValid: false, message: 'callback body carries no validationCode - nothing to verify' },
    wrongAmount: { isValid: false, message: 'validationCode does not match the computed hash' },
    otherReference: { isValid: false, message: 'validationCode does not match the computed hash' },
    unknownStatusAccepted: { isValid: true },
  };

  test("accepts the library's validationCode, in either letter case, and any status number", () => {
    expect(verifyCallback(body(), context)).toEqual(valid);
    expect(library.valid).toEqual({ isValid: true });
    expect(verifyCallback(body({ validationCode: validationCode.toUpperCase() }), context)).toEqual(valid);
    expect(verifyCallback(body({}, { paymentStatus: 99 }), context)).toEqual({
      isValid: true,
      response: { paymentStatus: 99, paymentReference },
    });
  });

  test.each([
    ['a changed code', body({ validationCode: `${validationCode.slice(0, -1)}${flip}` }), context, library.wrongCode],
    ['a short code', body({ validationCode: 'wrong' }), context, library.shortCode],
    ['no code at all', { response: { paymentReference, paymentStatus: 3 } }, context, library.noCode],
    ['no payment reference', body({}, { paymentReference: undefined }), context, library.noReference],
    ['a blank payment reference', body({}, { paymentReference: ' ' }), context, library.emptyReference],
    ['a body that is not an object', 'x', context, library.notObject],
    ['another amount', body(), { ...context, paymentAmount: 150.54 }, library.wrongAmount],
    ['another payment reference', body({}, { paymentReference: 'PR-1002' }), context, library.otherReference],
  ])("refuses %s with the library's message", (_name, input, ctx, expected) => {
    expect(verifyCallback(input, ctx)).toEqual({ isValid: false, message: expected.message });
  });

  // The library type-checks every documented field of the body, so a field of the wrong type is a malformed body, though the code is right.
  test.each([
    ['baseAmount as text', { baseAmount: '1' }],
    ['customerFee as text', { customerFee: '0.5' }],
    ['paymentStatus as text', { paymentStatus: '3' }],
    ['isPaymentSettledToMerchant as text', { isPaymentSettledToMerchant: 'yes' }],
    ['cardInformationSaved as text', { cardInformationSaved: 'true' }],
    ['merchantCode as a number', { merchantCode: 1337 }],
    ['additionalData.authCode as a number', { additionalData: { authCode: 5 } }],
    ['response as text', 'x'],
  ])('refuses a body with %s as malformed, like the library', (_name, response) => {
    const input = typeof response === 'string' ? { validationCode, response } : body({}, response);
    expect(verifyCallback(input, context)).toEqual({ isValid: false, message: 'malformed callback body' });
  });

  test('accepts a body with every documented field set, and keeps a field it does not know', () => {
    const response = {
      customerName: 'A',
      customerReference: 'R',
      merchantCode: '1',
      additionalReference: 'x',
      accountOrCardNo: '1',
      paymentAccount: 'a',
      paymentCard: 'c',
      cardCategory: 'c',
      baseAmount: 1.5,
      customerFee: 0.1,
      processorReference: 'p',
      processingDate: 'd',
      transactionSource: 1,
      transactionSourceString: 's',
      failureCode: 'f',
      failureReason: 'r',
      cardTypeValue: 1,
      cardTypeString: 'visa',
      paymentStatusString: 'Successful',
      fundsToMerchant: 1,
      settlementDate: 'd',
      isPaymentSettledToMerchant: true,
      processedAmount: 1,
      token: 't',
      cardInformationSaved: false,
      payToStatus: 'p',
      subCardTypeString: 's',
      sku1: 'a',
      sku2: 'b',
      additionalData: { authCode: 'A1', rrn: 'R1', stan: 'S1', extra: 1 },
      somethingNew: { a: 1 },
    };
    expect(verifyCallback(body({}, response), context)).toEqual(valid);
  });
});
