'use client';

import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'> & {
  id: string;
  invalid?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
};

/** Password field with a show/hide button. Paste and password managers work as with any password input. */
export default function PasswordInput({ id, invalid, inputRef, ...rest }: Props) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-input-wrap">
      <input
        {...rest}
        ref={inputRef}
        id={id}
        type={visible ? 'text' : 'password'}
        className="auth-input"
        aria-invalid={invalid ? true : undefined}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <button
        type="button"
        className="auth-toggle"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        aria-controls={id}
      >
        {visible ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
      </button>
    </div>
  );
}
