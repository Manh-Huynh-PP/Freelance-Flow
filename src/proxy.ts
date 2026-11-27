import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// Protected routes that require authentication
const protectedRoutes = [
  '/dashboard',
  '/api/tasks',
  '/api/quotes',
  '/api/embeddings',
  '/api/data',
];

// Public routes that don't require authentication
const publicRoutes = [
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/api/auth',
  '/api/share/', // Share API endpoints - public
  '/s/', // Share links remain public
];

/**
 * Optimistically inspects incoming cookies for a valid session token format.
 * Checks '__Host-ff_session' (production RFC 6265bis) and 'ff_session' (development).
 * Valid tokens must have length >= 32 characters.
 * Non-blocking: 0 external network requests from Edge runtime.
 */
function hasValidSessionCookie(request: NextRequest): boolean {
  const hostCookie = request.cookies.get('__Host-ff_session')?.value;
  if (hostCookie && hostCookie.trim().length >= 32) {
    return true;
  }
  const devCookie = request.cookies.get('ff_session')?.value;
  if (devCookie && devCookie.trim().length >= 32) {
    return true;
  }
  return false;
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Handle share links /s/{id} - these remain public
  if (pathname.startsWith('/s/') && pathname.length > 3) {
    return NextResponse.next();
  }

  // Allow public routes
  if (publicRoutes.some(route => pathname.startsWith(route))) {
    return NextResponse.next();
  }

  // Allow static files and Next.js internal routes
  if (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/favicon.ico') ||
    pathname.includes('.')
  ) {
    return NextResponse.next();
  }

  const isAuthenticated = hasValidSessionCookie(request);

  // Protect sensitive routes
  if (protectedRoutes.some(route => pathname.startsWith(route))) {
    if (!isAuthenticated) {
      // For API routes, return 401 JSON instead of redirecting to HTML login page
      if (pathname.startsWith('/api/')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const url = request.nextUrl.clone();
      url.pathname = '/auth/login';
      url.searchParams.set('next', pathname);
      return NextResponse.redirect(url);
    }
  }

  // Redirect authenticated users away from login/register to dashboard
  if (isAuthenticated && (pathname === '/auth/login' || pathname === '/auth/register')) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - api/auth (auth API routes)
     * - api/share (share API routes - public)
     * - s/ (share pages - public)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - manifest.json (PWA manifest)
     * - public folder
     */
    '/((?!api/auth|api/share/|s/|_next/static|_next/image|favicon.ico|manifest.json|public/).*)',
  ],
};
