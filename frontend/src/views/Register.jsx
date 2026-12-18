'use client';
// Kept for the legacy router entry (src/App.jsx); the registration page lives in components/auth/RegisterForm.
import React from 'react';
import RegisterForm from '@/components/auth/RegisterForm';

export default function Register() {
  return (
    <RegisterForm redirectParam={typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('redirect') : null} />
  );
}
