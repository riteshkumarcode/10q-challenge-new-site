import React from 'react';
import { MessageCircle } from 'lucide-react';

/** Original floating WhatsApp button. Rendered only for a number saved in Platform Settings. */
/** @param {Record<string, any>} props */
export default function WhatsAppButton({ phone = null }) {
  const digits = phone ? String(phone).replace(/\D/g, '') : '';
  if (digits.length < 10) return null;
  return (
    <a
      href={`https://wa.me/${digits}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Chat on WhatsApp"
      className="fixed bottom-6 right-6 z-50 bg-emerald-500 hover:bg-emerald-600 text-white p-3.5 rounded-full shadow-2xl flex items-center justify-center transition-transform hover:scale-110 whatsapp-pulse group"
    >
      <MessageCircle className="w-7 h-7 fill-white stroke-emerald-500" />
      <span className="max-w-0 overflow-hidden whitespace-nowrap group-hover:max-w-xs group-hover:ml-2 transition-all duration-300 font-bold text-sm">
        Chat with Us
      </span>
    </a>
  );
}

/** wa.me link for a verified number (or null). */
export function whatsappHref(phone, text) {
  const digits = phone ? String(phone).replace(/\D/g, '') : '';
  if (digits.length < 10) return null;
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}
