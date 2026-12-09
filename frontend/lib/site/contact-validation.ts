// Shared (client + server) validation for the public contact/enquiry form.

export interface ContactInput {
  name: string;
  email: string;
  phone: string;
  topic: string;
  message: string;
  consent: boolean;
}

export type ContactErrors = Partial<Record<keyof ContactInput, string>>;

export const CONTACT_LIMITS = { name: 100, email: 254, phone: 20, topic: 150, message: 2000, minMessage: 10, maxLinks: 3 } as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normaliseContactInput(raw: any): ContactInput {
  const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  return {
    name: str(raw?.name),
    email: str(raw?.email).toLowerCase(),
    phone: str(raw?.phone),
    topic: str(raw?.topic),
    message: typeof raw?.message === 'string' ? raw.message.replace(/\r\n/g, '\n').trim() : '',
    consent: raw?.consent === true,
  };
}

export function validateContactInput(v: ContactInput): ContactErrors {
  const e: ContactErrors = {};
  if (v.name.length < 2) e.name = 'Please enter your name.';
  else if (v.name.length > CONTACT_LIMITS.name) e.name = `Name must be at most ${CONTACT_LIMITS.name} characters.`;
  else if (/[<>{}]|https?:\/\//i.test(v.name)) e.name = 'Name contains characters that are not allowed.';

  if (!EMAIL_RE.test(v.email) || v.email.length > CONTACT_LIMITS.email) e.email = 'Please enter a valid email address.';

  if (v.phone) {
    const digits = v.phone.replace(/[\s\-()]/g, '');
    if (!/^\+?\d{10,15}$/.test(digits) || v.phone.length > CONTACT_LIMITS.phone) e.phone = 'Please enter a valid phone number (10–15 digits).';
  }

  if (v.topic.length > CONTACT_LIMITS.topic) e.topic = `Subject must be at most ${CONTACT_LIMITS.topic} characters.`;

  if (v.message.length < CONTACT_LIMITS.minMessage) e.message = `Please write at least ${CONTACT_LIMITS.minMessage} characters.`;
  else if (v.message.length > CONTACT_LIMITS.message) e.message = `Message must be at most ${CONTACT_LIMITS.message} characters.`;
  else if ((v.message.match(/https?:\/\//gi) || []).length > CONTACT_LIMITS.maxLinks) e.message = 'Please include fewer links in your message.';

  if (!v.consent) e.consent = 'Please confirm you agree to be contacted about your enquiry.';
  return e;
}
