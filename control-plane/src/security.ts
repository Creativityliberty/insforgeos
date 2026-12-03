import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface ControlPlaneAuthConfig {
  username: string;
  password: string;
  apiToken: string;
  publicUrl: string;
}

export function readControlPlaneAuthConfig(
  env: NodeJS.ProcessEnv = process.env
): ControlPlaneAuthConfig {
  return {
    username: env.CONTROL_PLANE_ADMIN_USERNAME?.trim() || 'admin',
    password: env.CONTROL_PLANE_ADMIN_PASSWORD ?? '',
    apiToken: env.CONTROL_PLANE_API_TOKEN ?? '',
    publicUrl: env.CONTROL_PLANE_PUBLIC_URL?.trim().replace(/\/$/, '') || '',
  };
}

export function hasConfiguredAuthentication(
  config: ControlPlaneAuthConfig
): boolean {
  return Boolean(config.password || config.apiToken);
}

function constantTimeEqual(actual: string, expected: string): boolean {
  if (!actual || !expected) return false;
  const actualDigest = crypto.createHash('sha256').update(actual).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

function decodeBasicCredentials(
  authorization: string
): { username: string; password: string } | null {
  if (!authorization.startsWith('Basic ')) return null;

  try {
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator < 0) return null;
    return {
      username: decoded.slice(0, separator),
      password: decoded.slice(separator + 1),
    };
  } catch {
    return null;
  }
}

export function isAuthorized(
  authorization: string | undefined,
  config: ControlPlaneAuthConfig
): boolean {
  if (!authorization || !hasConfiguredAuthentication(config)) return false;

  if (authorization.startsWith('Bearer ')) {
    return constantTimeEqual(authorization.slice(7), config.apiToken);
  }

  const basic = decodeBasicCredentials(authorization);
  if (!basic) return false;
  return (
    constantTimeEqual(basic.username, config.username) &&
    constantTimeEqual(basic.password, config.password)
  );
}

export function requireControlPlaneAuth(
  config: ControlPlaneAuthConfig
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!hasConfiguredAuthentication(config)) {
      res.status(503).json({
        error:
          'Control plane locked: configure CONTROL_PLANE_ADMIN_PASSWORD or CONTROL_PLANE_API_TOKEN.',
      });
      return;
    }

    if (isAuthorized(req.get('authorization'), config)) {
      next();
      return;
    }

    if (config.password) {
      res.set('WWW-Authenticate', 'Basic realm="InsForgeOS Control Plane", charset="UTF-8"');
    }
    res.status(401).json({ error: 'Authentication required.' });
  };
}

function expectedOrigin(req: Request, config: ControlPlaneAuthConfig): string {
  if (config.publicUrl) return new URL(config.publicUrl).origin;
  return `${req.protocol}://${req.get('host')}`;
}

/**
 * Basic credentials are sent automatically by browsers, so mutations also
 * require a non-simple header that cross-site forms cannot forge. Bearer API
 * clients are already protected by the Authorization preflight boundary.
 */
export function requireTrustedMutation(
  config: ControlPlaneAuthConfig
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      next();
      return;
    }

    const authorization = req.get('authorization') ?? '';
    if (authorization.startsWith('Bearer ')) {
      next();
      return;
    }

    if (req.get('x-control-plane-request') !== 'same-origin') {
      res.status(403).json({ error: 'Mutation request rejected.' });
      return;
    }

    const origin = req.get('origin');
    if (origin) {
      try {
        if (new URL(origin).origin !== expectedOrigin(req, config)) {
          res.status(403).json({ error: 'Mutation origin rejected.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Mutation origin rejected.' });
        return;
      }
    }

    next();
  };
}

export function applySecurityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
}
