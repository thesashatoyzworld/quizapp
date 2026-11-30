'use client';

import Script from 'next/script';
import { usePathname } from 'next/navigation';

// Microsoft Clarity (session recordings, heatmaps, rage clicks) on the whole cabinet and site,
// project «Залёты ниши» in Sasha's Clarity account. Never on /admin: Sasha's money, leads and
// clients must not leave for Microsoft. Inputs are masked by Clarity by default. Pages add their
// own tags with window.clarity('set', …) (see /zalety).
const CLARITY_ID = 'zlp1a0viwg';

export default function ClarityTag() {
  const path = usePathname() || '';
  if (path.startsWith('/admin')) return null;
  return (
    <Script id="clarity" strategy="afterInteractive">{`(function(c,l,a,r,i,t,y){if(c[a])return;c[a]=function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${CLARITY_ID}");`}</Script>
  );
}
