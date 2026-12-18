'use client';

import { useEffect, useState } from 'react';

/**
 * False in the server HTML and until React has taken over the page, then true. The auth forms keep
 * their submit button disabled until then: an early click would otherwise make the browser submit
 * the form on its own, without the page's checks.
 */
export function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}
