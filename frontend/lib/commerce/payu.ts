// ==============================================================================
// 10Q CHALLENGE LMS — PHASE 4.2 PAYU SANDBOX GATEWAY INTEGRATION
// Standard: Exact integer-paise arithmetic, server-to-server verify_payment,
// reverse SHA-512 hash validation, strict UDF cross-correlation.
// ==============================================================================

import * as crypto from 'node:crypto';
import { PricingEngine } from './pricing';
import { PayUInitiationParams } from './types';

export interface PayUVerificationResult {
  isValid: boolean;
  errorCode?: string;
  errorMessage?: string;
  gatewayPaymentId?: string; // mihpayid
  verifiedAmountPaise?: number;
  /** Lower-cased status from PayU verify_payment when it was obtained (e.g. 'success', 'failure', 'pending'). */
  gatewayStatus?: string;
  rawCallback?: any;
  rawVerification?: any;
}

export type PayUEnvironment = 'sandbox' | 'production';

/** Payment configuration is missing or invalid. Callers answer 503 and never create an order. */
export class PaymentConfigurationError extends Error {
  readonly code = 'PAYMENT_NOT_CONFIGURED';
  constructor(message: string) { super(message); this.name = 'PaymentConfigurationError'; }
}

/**
 * Phase 4.2: the PayU mode comes ONLY from the runtime variable PAYU_ENV.
 *   production            -> live PayU
 *   sandbox | test        -> PayU sandbox ("test" is an explicit synonym used by the test suites)
 *   unset                 -> sandbox outside NODE_ENV=production; REFUSED in production
 *   anything else         -> REFUSED in every environment
 * The mode is never inferred from the application / site URL (those are compiled into the build and
 * would turn a production-URL build into live mode implicitly), and NEXT_PUBLIC_PAYU_ENV is no longer
 * read (NEXT_PUBLIC_* values are compiled in at build time). The value itself is never echoed.
 */
export function resolvePayuMode(env: Record<string, string | undefined> = process.env): PayUEnvironment {
  const raw = (env.PAYU_ENV ?? '').trim().toLowerCase();
  if (raw === 'production') return 'production';
  if (raw === 'sandbox' || raw === 'test') return 'sandbox';
  if (raw === '') {
    if (env.NODE_ENV === 'production') {
      throw new PaymentConfigurationError(
        '[PayUService] Configuration Error: PAYU_ENV must be set explicitly to "production" or "sandbox" when NODE_ENV=production.'
      );
    }
    return 'sandbox';
  }
  throw new PaymentConfigurationError('[PayUService] Configuration Error: PAYU_ENV has an invalid value. Allowed: "production" or "sandbox".');
}

/**
 * 2026-12-12 (owner-approved): while the site is public but PayU is still in SANDBOX mode, a sandbox
 * "payment" (PayU test cards) must never give a member of the public real access. In a production
 * build (NODE_ENV=production) sandbox checkout is therefore closed to everyone except the accounts
 * listed in PAYU_SANDBOX_TEST_EMAILS (comma-separated, owner-controlled test accounts; default:
 * nobody). Live mode (PAYU_ENV=production) is unaffected. Outside production builds (local
 * development and the test suites) sandbox checkout stays open.
 */
export class PaymentsNotOpenError extends Error {
  readonly code = 'PAYMENTS_NOT_OPEN';
  constructor() { super('Online payments are not open yet.'); this.name = 'PaymentsNotOpenError'; }
}

export function sandboxCheckoutAllowed(accountEmail: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (resolvePayuMode(env) !== 'sandbox') return true;
  if (env.NODE_ENV !== 'production') return true;
  const allowed = String(env.PAYU_SANDBOX_TEST_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));
  const email = String(accountEmail || '').trim().toLowerCase();
  return !!email && allowed.includes(email);
}

export class PayUService {
  public static getEnvironment(): PayUEnvironment {
    return resolvePayuMode(process.env);
  }

  /**
   * Validates the complete payment configuration for the current mode (mode, key, salt, payment and
   * verification URLs) without returning or logging any value. Throws PaymentConfigurationError.
   */
  public static assertConfigured(): PayUEnvironment {
    const mode = this.getEnvironment();
    try {
      this.getKey(); this.getSalt(); this.getPaymentUrl(); this.getPostServiceUrl();
    } catch (e: any) {
      if (e instanceof PaymentConfigurationError) throw e;
      throw new PaymentConfigurationError(String(e?.message || 'Payment configuration is invalid.'));
    }
    return mode;
  }

  public static getKey(): string {
    const env = this.getEnvironment();
    const key = process.env.PAYU_MERCHANT_KEY;

    if (env === 'production') {
      if (!key || key.trim() === '' || key === 'gtKFFx' || key === 'YourPayUMerchantKeyHere') {
        throw new PaymentConfigurationError(
          '[PayUService] Production Configuration Error: Valid production PAYU_MERCHANT_KEY is required in production environment. Silently falling back to sandbox credentials is not permitted.'
        );
      }
      return key.trim();
    }

    return key || 'gtKFFx'; // Standard PayU Sandbox Test Key
  }

  public static getSalt(): string {
    const env = this.getEnvironment();
    const salt = process.env.PAYU_MERCHANT_SALT;

    if (env === 'production') {
      if (!salt || salt.trim() === '' || salt === '4R38IvwiV57FwVpsgOvTXBdLE4tHUXFW' || salt === 'YourPayUMerchantSaltHere') {
        throw new PaymentConfigurationError(
          '[PayUService] Production Configuration Error: Valid production PAYU_MERCHANT_SALT is required in production environment. Silently falling back to sandbox credentials is not permitted.'
        );
      }
      return salt.trim();
    }

    return salt || '4R38IvwiV57FwVpsgOvTXBdLE4tHUXFW'; // Active PayU Sandbox Test Salt
  }

  public static getPaymentUrl(): string {
    const env = this.getEnvironment();
    if (env === 'production') {
      const url = process.env.PAYU_PAYMENT_URL || 'https://secure.payu.in/_payment';
      if (url.includes('test.payu.in')) {
        throw new PaymentConfigurationError('[PayUService] Production Configuration Error: PAYU_PAYMENT_URL cannot point to test sandbox in production.');
      }
      return url;
    }
    return process.env.PAYU_PAYMENT_URL || 'https://test.payu.in/_payment';
  }

  public static getPostServiceUrl(): string {
    const env = this.getEnvironment();
    if (env === 'production') {
      const url = process.env.PAYU_POST_SERVICE_URL || 'https://info.payu.in/merchant/postservice.php?form=2';
      if (url.includes('test.payu.in')) {
        throw new PaymentConfigurationError('[PayUService] Production Configuration Error: PAYU_POST_SERVICE_URL cannot point to test sandbox in production.');
      }
      return url;
    }
    return process.env.PAYU_POST_SERVICE_URL || 'https://test.payu.in/merchant/postservice.php?form=2';
  }

  /**
   * Sanitizes sensitive payment keys and salts before logging
   */
  public static sanitizeForLog(data: any): any {
    if (!data || typeof data !== 'object') return data;
    if (Array.isArray(data)) return data.map((item) => this.sanitizeForLog(item));

    const sanitized: Record<string, any> = {};
    for (const [k, v] of Object.entries(data)) {
      const lk = k.toLowerCase();
      if (lk.includes('salt')) {
        sanitized[k] = '[REDACTED_SALT]';
      } else if (lk.includes('password') || lk.includes('secret') || lk === 'cvv') {
        sanitized[k] = '[REDACTED]';
      } else if (lk === 'key' && typeof v === 'string') {
        sanitized[k] = v.length > 4 ? `${v.slice(0, 2)}***${v.slice(-2)}` : '***';
      } else if (lk === 'hash' && typeof v === 'string') {
        sanitized[k] = v.length > 10 ? `${v.slice(0, 6)}...${v.slice(-4)}` : '***';
      } else if (v && typeof v === 'object') {
        sanitized[k] = this.sanitizeForLog(v);
      } else {
        sanitized[k] = v;
      }
    }
    return sanitized;
  }

  /**
   * Generate SHA-512 Payment Initiation Hash
   * Formula: sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT)
   */
  public static generatePaymentHash(params: {
    txnid: string;
    amount: string; // e.g. "999.00"
    productinfo: string;
    firstname: string;
    email: string;
    udf1: string; // payment_attempt_id
    udf2: string; // order_id
    udf3?: string;
    udf4?: string;
    udf5?: string;
  }): string {
    const key = this.getKey();
    const salt = this.getSalt();
    const hashString = [
      key,
      params.txnid,
      params.amount,
      params.productinfo,
      params.firstname,
      params.email,
      params.udf1 || '',
      params.udf2 || '',
      params.udf3 || '',
      params.udf4 || '',
      params.udf5 || '',
      '', '', '', '', '', // udf6 - udf10 empty
      salt,
    ].join('|');

    return crypto.createHash('sha512').update(hashString).digest('hex').toLowerCase();
  }

  /**
   * Validate Reverse SHA-512 Hash on PayU Callback (PayU documented response hash).
   * Formula: sha512(SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
   *   (the five empty slots between status and udf5 are udf10..udf6, mirroring the request hash)
   * With additional charges: sha512(additional_charges|SALT|status||||||udf5|...|key)
   * Source: https://docs.payu.in/docs/generate-hash-merchant-hosted
   */
  public static verifyCallbackHash(payload: Record<string, any>): boolean {
    const key = this.getKey();
    const salt = this.getSalt();
    const field = (v: any): string => (v === undefined || v === null ? '' : String(v));

    const hash = field(payload.hash).toLowerCase();
    const status = field(payload.status);
    const txnid = field(payload.txnid);
    const amount = field(payload.amount);

    // Required fields; SHA-512 hex digest only.
    if (!/^[0-9a-f]{128}$/.test(hash) || !status || !txnid || !amount) {
      return false;
    }
    if (field(payload.key) !== key) {
      return false;
    }

    const baseSequence = [
      salt,
      status,
      '', '', '', '', '', // udf10 - udf6 (empty)
      field(payload.udf5),
      field(payload.udf4),
      field(payload.udf3),
      field(payload.udf2),
      field(payload.udf1),
      field(payload.email),
      field(payload.firstname),
      field(payload.productinfo),
      amount,
      txnid,
      key,
    ].join('|');

    const additionalCharges = field(payload.additionalCharges ?? payload.additional_charges);
    const calculatedSequence = additionalCharges ? `${additionalCharges}|${baseSequence}` : baseSequence;

    const expected = Buffer.from(crypto.createHash('sha512').update(calculatedSequence).digest('hex'), 'hex');
    const received = Buffer.from(hash, 'hex');
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
  }

  private static mockVerifyPaymentFn: ((txnid: string) => Promise<any | null>) | null = null;

  /**
   * TEST-ONLY seam. A mock verifier may only be installed and used in isolated
   * automated tests (TEST_DATABASE_MODE=isolated). It is never reachable via env
   * flags or HTTP, and it is refused anywhere else.
   */
  public static setMockVerifyPayment(fn: ((txnid: string) => Promise<any | null>) | null): void {
    if (fn && process.env.TEST_DATABASE_MODE !== 'isolated') {
      throw new Error('[PayUService] Mock verify_payment is only permitted when TEST_DATABASE_MODE=isolated.');
    }
    this.mockVerifyPaymentFn = fn;
  }

  /**
   * Authoritative Server-to-Server verify_payment API Call to PayU PostService
   * Hash Formula: sha512(key|command|var1|salt)
   */
  public static async callVerifyPayment(txnid: string): Promise<any | null> {
    if (this.mockVerifyPaymentFn) {
      if (process.env.TEST_DATABASE_MODE !== 'isolated') {
        throw new Error('[PayUService] Mock verify_payment is only permitted when TEST_DATABASE_MODE=isolated.');
      }
      return await this.mockVerifyPaymentFn(txnid);
    }

    const key = this.getKey();
    const salt = this.getSalt();
    const command = 'verify_payment';

    const hashStr = `${key}|${command}|${txnid}|${salt}`;
    const hash = crypto.createHash('sha512').update(hashStr).digest('hex').toLowerCase();

    const formParams = new URLSearchParams();
    formParams.append('key', key);
    formParams.append('command', command);
    formParams.append('var1', txnid);
    formParams.append('hash', hash);

    try {
      const res = await fetch(this.getPostServiceUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formParams.toString(),
      });

      if (!res.ok) {
        throw new Error(`PayU PostService HTTP error: ${res.status} ${res.statusText}`);
      }

      const data = await res.json();
      const details = data && data.status === 1 && data.transaction_details ? data.transaction_details[txnid] : null;
      // Fail closed: a missing, failed or malformed verification response is NEVER a success.
      // (No simulated/fabricated results in any environment, including sandbox.)
      if (!details || typeof details !== 'object') {
        return null;
      }
      return details;
    } catch (err: any) {
      // Fail closed: network/HTTP/parse errors mean "not verified".
      console.warn('[PayU PostService verify_payment warning]', err?.message);
      return null;
    }
  }

  /**
   * Complete End-to-End Callback Verification Pipeline
   */
  public static async verifyCallbackEndToEnd(
    callbackPayload: Record<string, any>,
    expectedOrder: { id: string; netPayableAmountPaise: number; currency: string },
    expectedAttempt: { id: string; attemptedAmountPaise: number; merchantTxnId: string }
  ): Promise<PayUVerificationResult> {
    // 0. Server-side correlation and currency (before any gateway call)
    if (String(expectedOrder.currency || '').toUpperCase() !== 'INR') {
      return {
        isValid: false,
        errorCode: 'CURRENCY_MISMATCH',
        errorMessage: 'Order currency is not INR; PayU settlement is INR-only.',
      };
    }
    if (!expectedAttempt.merchantTxnId || String(callbackPayload.txnid || '') !== expectedAttempt.merchantTxnId) {
      return {
        isValid: false,
        errorCode: 'TXNID_ATTEMPT_MISMATCH',
        errorMessage: 'Callback txnid does not match the server-generated transaction ID of this payment attempt.',
      };
    }

    // 1. Verify Reverse Hash
    if (!this.verifyCallbackHash(callbackPayload)) {
      return {
        isValid: false,
        errorCode: 'INVALID_CALLBACK_HASH',
        errorMessage: 'PayU callback reverse SHA-512 hash does not match.',
        rawCallback: callbackPayload,
      };
    }

    const txnid = callbackPayload.txnid;
    if (!txnid) {
      return {
        isValid: false,
        errorCode: 'MISSING_TXNID',
        errorMessage: 'PayU callback payload is missing txnid.',
        rawCallback: callbackPayload,
      };
    }

    // 2. Authoritative PostService Verification
    const verifyDetails = await this.callVerifyPayment(txnid);
    if (!verifyDetails) {
      return {
        isValid: false,
        errorCode: 'POSTSERVICE_VERIFICATION_FAILED',
        errorMessage: 'PayU PostService verify_payment did not return transaction details.',
        rawCallback: callbackPayload,
      };
    }

    // 3. Status checks — only an exact PayU "success" is a success. Pending, failure,
    //    "Not Found", empty or unknown statuses are all "not verified".
    const gatewayStatus = String(verifyDetails.status ?? '').trim().toLowerCase();
    if (gatewayStatus !== 'success') {
      return {
        isValid: false,
        errorCode: 'GATEWAY_NON_SUCCESS',
        errorMessage: `PayU authoritative status is not success.`,
        gatewayStatus,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    // 4. Cross-Verification of txnid and mihpayid
    //    (transaction_details is keyed by txnid; if PayU also echoes txnid it must match)
    if (verifyDetails.txnid !== undefined && verifyDetails.txnid !== null && String(verifyDetails.txnid) !== txnid) {
      return {
        isValid: false,
        errorCode: 'TXNID_MISMATCH',
        errorMessage: `TxnId mismatch: Callback has "${txnid}" but PostService verified "${verifyDetails.txnid}".`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    // The gateway payment ID must come from the server-to-server verification. The callback's
    // mihpayid is NOT covered by the reverse hash, so it is only cross-checked, never trusted.
    const mihpayid = String(verifyDetails.mihpayid ?? verifyDetails.mihpayupid ?? '').trim();
    if (!mihpayid || mihpayid.toLowerCase() === 'not found') {
      return {
        isValid: false,
        errorCode: 'MISSING_MIHPAYID',
        errorMessage: 'PayU verify_payment did not return a payment ID (mihpayid).',
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }
    const callbackMihpayid = String(callbackPayload.mihpayid ?? '').trim();
    if (callbackMihpayid && callbackMihpayid !== mihpayid) {
      return {
        isValid: false,
        errorCode: 'MIHPAYID_MISMATCH',
        errorMessage: 'Callback mihpayid does not match the PayU-verified payment ID.',
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    // 5. Exact Integer-Paise Amount Validation — the verified amount is mandatory
    //    (never fall back to the client-posted callback amount).
    if (verifyDetails.amt === undefined || verifyDetails.amt === null || String(verifyDetails.amt).trim() === '') {
      return {
        isValid: false,
        errorCode: 'VERIFIED_AMOUNT_MISSING',
        errorMessage: 'PayU verify_payment did not return the transaction amount.',
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }
    let callbackPaise: number;
    let verifiedPaise: number;
    try {
      callbackPaise = PricingEngine.toPaise(callbackPayload.amount);
      verifiedPaise = PricingEngine.toPaise(verifyDetails.amt);
    } catch {
      return {
        isValid: false,
        errorCode: 'INVALID_AMOUNT_FORMAT',
        errorMessage: 'Callback or verified amount is not a valid INR amount.',
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    if (callbackPaise !== verifiedPaise) {
      return {
        isValid: false,
        errorCode: 'CALLBACK_VERIFIED_AMOUNT_MISMATCH',
        errorMessage: `Callback amount (${callbackPaise} paise) does not match PostService verified amount (${verifiedPaise} paise).`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    if (verifiedPaise !== expectedOrder.netPayableAmountPaise) {
      return {
        isValid: false,
        errorCode: 'ORDER_AMOUNT_MISMATCH',
        errorMessage: `Verified amount (${verifiedPaise} paise) does not match expected order net payable (${expectedOrder.netPayableAmountPaise} paise).`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    if (verifiedPaise !== expectedAttempt.attemptedAmountPaise) {
      return {
        isValid: false,
        errorCode: 'ATTEMPT_AMOUNT_MISMATCH',
        errorMessage: `Verified amount (${verifiedPaise} paise) does not match attempt amount (${expectedAttempt.attemptedAmountPaise} paise).`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    // 6. UDF Correlation Validation
    const verifiedOrderId = String(verifyDetails.udf2 || '').trim();
    const verifiedAttemptId = String(verifyDetails.udf1 || '').trim();

    if (verifiedOrderId && verifiedOrderId !== expectedOrder.id) {
      return {
        isValid: false,
        errorCode: 'CORRELATION_ORDER_MISMATCH',
        errorMessage: `Verified udf2 orderId (${verifiedOrderId}) does not match expected orderId (${expectedOrder.id}).`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    if (verifiedAttemptId && verifiedAttemptId !== expectedAttempt.id) {
      return {
        isValid: false,
        errorCode: 'CORRELATION_ATTEMPT_MISMATCH',
        errorMessage: `Verified udf1 attemptId (${verifiedAttemptId}) does not match expected attemptId (${expectedAttempt.id}).`,
        rawCallback: callbackPayload,
        rawVerification: verifyDetails,
      };
    }

    return {
      isValid: true,
      gatewayPaymentId: mihpayid,
      verifiedAmountPaise: verifiedPaise,
      gatewayStatus,
      rawCallback: callbackPayload,
      rawVerification: verifyDetails,
    };
  }
}
