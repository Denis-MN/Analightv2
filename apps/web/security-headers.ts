// Headers for the web app's own pages (SEC-B-10, architecture/07 section 11).
// `vite preview` sends them, so the built app is always tried under this CSP.
// The production image serves the same list (P0-13).
//
// No inline script or style, and nothing from another origin. img-src allows
// data: for the two-step sign in QR code, which the API returns as an image.
// HSTS asks for no preload until the production domain is settled (SEC-C-43).
export const WEB_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    // The name and icons a browser shows for the site. Without it, default-src stops them.
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; '),
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
