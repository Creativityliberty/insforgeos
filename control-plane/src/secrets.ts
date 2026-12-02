import crypto from 'node:crypto';

export interface ProjectSecrets {
  jwtSecret: string;
  encryptionKey: string;
  postgresPassword: string;
  rootAdminPassword: string;
}

/**
 * Generate cryptographically strong, distinct secrets for an InsForge stack.
 */
export function generateProjectSecrets(): ProjectSecrets {
  return {
    jwtSecret: crypto.randomBytes(32).toString('hex'),
    encryptionKey: crypto.randomBytes(32).toString('hex'),
    postgresPassword: crypto.randomBytes(24).toString('base64url'),
    rootAdminPassword: crypto.randomBytes(16).toString('base64url'),
  };
}

/**
 * Convert a human-readable project name into a DNS-safe slug.
 */
export function slugifyProjectName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
