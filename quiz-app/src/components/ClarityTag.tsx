'use client';

import Script from 'next/script';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

// Microsoft Clarity (session recordings, heatmaps, rage clicks) on the whole cabinet and site,
// project «Залёты ниши» in Sasha's Clarity account. Never on /admin: Sasha's money, leads and
// clients must not leave for Microsoft. Inputs are masked by Clarity by default. Pages add their
// own tags with window.clarity('set', …) (see /zalety).
const CLARITY_ID = 'zlp1a0viwg';

export default function ClarityTag() {
  const path = usePathname() || '';
  const admin = path.startsWith('/admin') || path.startsWith('/svodka');
  // Moving from the cabinet into /admin without a reload: stop recording, resume on the way out.
  useEffect(() => {
    const c = (window as unknown as { clarity?: unknown }).clarity;
    if (typeof c === 'function') { try { (c as (a: string) => void)(admin ? 'stop' : 'start'); } catch { /* noop */ } }
  }, [admin]);
  if (admin) return null;
  // The id must not be «clarity»: an element id becomes window.clarity, the snippet then thinks
  // Clarity is already there and never loads it (02.12: no recordings at all).
  return (
    <Script id="ms-clarity-tag" strategy="afterInteractive">{`(function(c,l,a,r,i,t,y){if(c[a])return;c[a]=function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${CLARITY_ID}");`}</Script>
  );
}
