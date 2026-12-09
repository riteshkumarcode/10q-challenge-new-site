'use client';
import React, { useRef, useState } from 'react';
import { Link } from '@/src/compat/router';
import { Mail, Phone, MapPin, Send, MessageCircle, CheckCircle2 } from 'lucide-react';
import { FaFacebookF, FaInstagram, FaYoutube } from 'react-icons/fa6';
import { normaliseContactInput, validateContactInput, CONTACT_LIMITS } from '@/lib/site/contact-validation';

const SOCIAL_ICONS = { Facebook: FaFacebookF, Instagram: FaInstagram, YouTube: FaYoutube };
const inputBase =
  'w-full bg-slate-50 border rounded-xl px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-amber-500 focus:bg-white transition-all';

/**
 * Original contact page. The form posts to /api/contact, which validates and stores the
 * enquiry; contact details are shown only when saved by an admin in Platform Settings.
 */
/** @param {Record<string, any>} props */
export default function Contact({ contact = {}, whatsappUrl = null, defaultTopic = '', socialLinks = [] }) {
  const startedAt = useRef(Date.now());
  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState('idle');
  const [serverError, setServerError] = useState('');
  const [reference, setReference] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const raw = {
      name: fd.get('name'), email: fd.get('email'), phone: fd.get('phone'), topic: fd.get('topic'), message: fd.get('message'),
      consent: fd.get('consent') === 'on', website: fd.get('website'), elapsedMs: Date.now() - startedAt.current,
    };
    const clientErrors = validateContactInput(normaliseContactInput(raw));
    setErrors(clientErrors);
    setServerError('');
    if (Object.keys(clientErrors).length) {
      form.elements.namedItem(Object.keys(clientErrors)[0])?.focus?.();
      return;
    }
    setStatus('sending');
    try {
      const res = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(raw) });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success && json?.reference) {
        setReference(json.reference);
        setStatus('saved');
        return;
      }
      if (json?.fieldErrors) setErrors(json.fieldErrors);
      setServerError(json?.error || 'Something went wrong. Please try again.');
      setStatus('error');
    } catch {
      setServerError('Network error — your enquiry was not sent. Please check your connection and try again.');
      setStatus('error');
    }
  }

  const fieldProps = (k) => ({
    'aria-invalid': errors[k] ? true : undefined,
    'aria-describedby': errors[k] ? `${k}-error` : undefined,
    className: `${inputBase} ${errors[k] ? 'border-rose-400' : 'border-slate-200'}`,
  });
  const err = (k) => (errors[k] ? <p id={`${k}-error`} className="mt-1.5 text-xs font-semibold text-rose-600">{errors[k]}</p> : null);

  return (
    <main className="min-h-screen bg-white text-slate-900 pt-24 pb-16">

      {/* Header */}
      <section className="py-16 bg-slate-50 border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <span className="text-amber-700 font-extrabold text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block mb-3 border border-amber-200">
            Get In Touch
          </span>
          <h1 className="text-3xl sm:text-5xl font-black text-slate-900 tracking-tight">
            Contact 10Q Challenge Team
          </h1>
          <p className="text-slate-600 text-base sm:text-lg mt-3 font-normal">
            Have questions regarding batches, test series, or mentorship programs? We are here to help you!
          </p>
        </div>
      </section>

      {/* Main Content */}
      <section className="py-16 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">

            {/* Info Cards */}
            <div className="lg:col-span-5 space-y-6">
              <div className="bg-slate-50 p-8 rounded-3xl border border-slate-200 space-y-6 shadow-sm">
                <h2 className="text-2xl font-extrabold text-slate-900">Contact Information</h2>

                <div className="space-y-5 text-sm text-slate-700">
                  {contact.email && (
                    <div className="flex items-start space-x-4">
                      <div className="p-3 bg-amber-100 text-amber-700 rounded-xl border border-amber-200">
                        <Mail className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-xs text-slate-500 font-bold uppercase">Email Support</div>
                        <a href={`mailto:${contact.email}`} className="font-semibold text-slate-900 mt-0.5 block hover:text-amber-700">{contact.email}</a>
                      </div>
                    </div>
                  )}

                  {contact.phone && (
                    <div className="flex items-start space-x-4">
                      <div className="p-3 bg-emerald-100 text-emerald-700 rounded-xl border border-emerald-200">
                        <Phone className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-xs text-slate-500 font-bold uppercase">WhatsApp / Helpline</div>
                        <a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`} className="font-semibold text-slate-900 mt-0.5 block hover:text-amber-700">{contact.phone}</a>
                      </div>
                    </div>
                  )}

                  <div className="flex items-start space-x-4">
                    <div className="p-3 bg-blue-100 text-blue-700 rounded-xl border border-blue-200">
                      <MapPin className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 font-bold uppercase">Online Enquiries</div>
                      <div className="font-semibold text-slate-900 mt-0.5">Serving aspirants across India</div>
                    </div>
                  </div>
                </div>

                {whatsappUrl && (
                  <div className="pt-6 border-t border-slate-200">
                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm rounded-xl flex items-center justify-center space-x-2 transition-colors shadow-md cursor-pointer"
                    >
                      <MessageCircle className="w-5 h-5" />
                      <span>Quick Chat on WhatsApp</span>
                    </a>
                  </div>
                )}
              </div>

              {/* Follow Us (official profiles) */}
              {socialLinks.length > 0 && (
                <div className="bg-slate-50 rounded-3xl border border-slate-200 p-8 shadow-sm space-y-4">
                  <h2 className="font-extrabold text-slate-900 text-lg">Follow 10Q Challenge</h2>
                  <ul className="flex flex-wrap gap-3">
                    {socialLinks.map((s) => {
                      const Icon = SOCIAL_ICONS[s.label];
                      return (
                        <li key={s.label}>
                          <a href={s.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 px-4 py-2.5 bg-white rounded-xl border border-slate-200 hover:border-amber-400 text-xs font-bold text-slate-700 transition-all">
                            {Icon && <Icon className="w-3.5 h-3.5 text-amber-600" />}
                            <span>{s.label}</span>
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>

            {/* Form */}
            <div className="lg:col-span-7 bg-white p-8 sm:p-10 rounded-3xl border border-slate-200 shadow-xl">
              <h2 className="text-2xl font-extrabold text-slate-900 mb-6">Send Us a Message</h2>

              {status === 'saved' ? (
                <div role="status" className="p-6 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-800 flex items-start space-x-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-600 flex-shrink-0" />
                  <div className="text-sm">
                    <p className="font-bold">Thank you for reaching out! We have received your enquiry.</p>
                    <p className="mt-1">Your reference number is <strong>{reference}</strong>. Our team will contact you using the details you provided.</p>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-5">
                  {serverError && (
                    <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm font-semibold text-rose-700">{serverError}</p>
                  )}
                  {defaultTopic && (
                    <p className="text-xs font-semibold text-slate-600 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5">
                      Regarding: <span className="text-slate-900">{defaultTopic}</span>
                    </p>
                  )}
                  <input type="hidden" name="topic" value={defaultTopic} />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <div>
                      <label htmlFor="name" className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">Your Name</label>
                      <input id="name" name="name" type="text" autoComplete="name" maxLength={CONTACT_LIMITS.name} placeholder="Your full name" {...fieldProps('name')} />
                      {err('name')}
                    </div>
                    <div>
                      <label htmlFor="email" className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">Email Address</label>
                      <input id="email" name="email" type="email" autoComplete="email" maxLength={CONTACT_LIMITS.email} placeholder="you@example.com" {...fieldProps('email')} />
                      {err('email')}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="phone" className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
                      Phone Number <span className="normal-case font-semibold text-slate-400">(optional)</span>
                    </label>
                    <input id="phone" name="phone" type="tel" autoComplete="tel" maxLength={CONTACT_LIMITS.phone} placeholder="Your mobile number" {...fieldProps('phone')} />
                    {err('phone')}
                  </div>

                  <div>
                    <label htmlFor="message" className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">Your Message</label>
                    <textarea
                      id="message"
                      name="message"
                      rows={4}
                      maxLength={CONTACT_LIMITS.message}
                      placeholder="Tell us which exam you are preparing for..."
                      {...fieldProps('message')}
                      className={`${fieldProps('message').className} resize-none`}
                    />
                    {err('message')}
                  </div>

                  {/* Honeypot: hidden from people and assistive tech */}
                  <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
                    <label htmlFor="website">Website</label>
                    <input id="website" name="website" tabIndex={-1} autoComplete="off" />
                  </div>

                  <div>
                    <label className="flex items-start gap-3 text-xs text-slate-600 leading-relaxed">
                      <input
                        type="checkbox"
                        name="consent"
                        className="mt-0.5 h-4 w-4 accent-amber-500"
                        aria-invalid={errors.consent ? true : undefined}
                        aria-describedby={errors.consent ? 'consent-error' : undefined}
                      />
                      <span>
                        I agree that 10Q Challenge may store these details and contact me about this enquiry, as described in the{' '}
                        <Link to="/privacy" className="font-bold text-amber-700 underline">privacy policy</Link>.
                      </span>
                    </label>
                    {err('consent')}
                  </div>

                  <button
                    type="submit"
                    disabled={status === 'sending'}
                    className="w-full py-4 bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-sm rounded-xl transition-all shadow-md flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-70"
                  >
                    <Send className="w-4 h-4" />
                    <span>{status === 'sending' ? 'Sending…' : 'Send Message'}</span>
                  </button>
                </form>
              )}
            </div>

          </div>
        </div>
      </section>

    </main>
  );
}
