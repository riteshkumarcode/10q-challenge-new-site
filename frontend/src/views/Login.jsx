'use client';
// Kept for the legacy router entry (src/App.jsx); the sign-in page lives in components/auth/LoginForm.
import React from 'react';
import LoginForm from '@/components/auth/LoginForm';

export default function Login() {
  return (
    <LoginForm redirectParam={typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('redirect') : null} forbidden={false} />
  );
}
