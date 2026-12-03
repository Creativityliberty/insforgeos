import type { GlobalSettings, ProjectRecord } from './store.js';

export const SECRET_SETTING_KEYS = [
  's3AccessKeyId',
  's3SecretAccessKey',
  'openrouterApiKey',
  'googleClientSecret',
  'githubClientSecret',
  'discordClientSecret',
  'stripeTestSecretKey',
  'stripeLiveSecretKey',
  'vercelToken',
] as const satisfies ReadonlyArray<keyof GlobalSettings>;

const STRING_SETTING_KEYS = [
  's3EndpointUrl',
  's3ConsoleUrl',
  's3Region',
  's3AccessKeyId',
  's3SecretAccessKey',
  'maxFileSize',
  'openrouterApiKey',
  'googleClientId',
  'googleClientSecret',
  'githubClientId',
  'githubClientSecret',
  'discordClientId',
  'discordClientSecret',
  'stripeTestSecretKey',
  'stripeLiveSecretKey',
  'vercelToken',
  'vercelTeamId',
  'vercelProjectId',
] as const satisfies ReadonlyArray<keyof GlobalSettings>;

const ALLOWED_SETTING_KEYS = new Set<string>([
  's3Enabled',
  ...STRING_SETTING_KEYS,
]);

const URL_SETTING_KEYS = new Set<keyof GlobalSettings>([
  's3EndpointUrl',
  's3ConsoleUrl',
]);

export class InputValidationError extends Error {}

export function projectSummary(project: ProjectRecord) {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    domainUrl: project.domainUrl,
    s3Bucket: project.s3Bucket,
    createdAt: project.createdAt,
  };
}

export function settingsResponse(settings: GlobalSettings) {
  const secretStatus = Object.fromEntries(
    SECRET_SETTING_KEYS.map((key) => [key, Boolean(settings[key])])
  );

  return {
    settings: {
      s3Enabled: settings.s3Enabled,
      s3EndpointUrl: settings.s3EndpointUrl,
      s3ConsoleUrl: settings.s3ConsoleUrl,
      s3Region: settings.s3Region,
      maxFileSize: settings.maxFileSize,
      googleClientId: settings.googleClientId,
      githubClientId: settings.githubClientId,
      discordClientId: settings.discordClientId,
      vercelTeamId: settings.vercelTeamId,
      vercelProjectId: settings.vercelProjectId,
    },
    secretStatus,
  };
}

export function validateSettingsPatch(input: unknown): Partial<GlobalSettings> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InputValidationError('Invalid settings payload.');
  }

  const patch: Partial<GlobalSettings> = {};
  for (const [rawKey, rawValue] of Object.entries(input)) {
    if (!ALLOWED_SETTING_KEYS.has(rawKey)) {
      throw new InputValidationError(`Unknown setting: ${rawKey}`);
    }

    const key = rawKey as keyof GlobalSettings;
    if (key === 's3Enabled') {
      if (typeof rawValue !== 'boolean') {
        throw new InputValidationError('s3Enabled must be a boolean.');
      }
      patch.s3Enabled = rawValue;
      continue;
    }

    if (typeof rawValue !== 'string' || rawValue.length > 4096) {
      throw new InputValidationError(`${rawKey} must be a short string.`);
    }

    // Empty secret inputs mean "keep the current value" because secrets are
    // intentionally never returned to the browser.
    if (
      SECRET_SETTING_KEYS.includes(key as (typeof SECRET_SETTING_KEYS)[number]) &&
      rawValue === ''
    ) {
      continue;
    }

    const value = rawValue.trim();
    if (URL_SETTING_KEYS.has(key) && value) {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new InputValidationError(`${rawKey} must be a valid URL.`);
      }
      if (!['https:', 'http:'].includes(parsed.protocol)) {
        throw new InputValidationError(`${rawKey} must use HTTP or HTTPS.`);
      }
    }

    if (key === 'maxFileSize') {
      const bytes = Number(value);
      if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 5_000_000_000) {
        throw new InputValidationError('maxFileSize is outside the allowed range.');
      }
    }

    (patch as Record<string, unknown>)[key] = value;
  }

  return patch;
}
