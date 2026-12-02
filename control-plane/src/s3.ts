import crypto from 'node:crypto';

export interface S3Config {
  endpointUrl: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  consoleUrl?: string;
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function getSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service: string
): Buffer {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

async function s3SignedFetch(
  config: S3Config,
  method: string,
  urlPath: string
): Promise<Response> {
  const base = config.endpointUrl.replace(/\/$/, '');
  const parsed = new URL(`${base}${urlPath}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex('');

  const host = parsed.host;
  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    parsed.pathname,
    parsed.search.replace(/^\?/, ''),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = getSigningKey(
    config.secretAccessKey,
    dateStamp,
    config.region,
    's3'
  );
  const signature = crypto
    .createHmac('sha256', signingKey)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return fetch(parsed.toString(), {
    method,
    headers: {
      Authorization: authorization,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
    },
  });
}

export function isS3Configured(config: S3Config): boolean {
  return Boolean(
    config.endpointUrl && config.accessKeyId && config.secretAccessKey
  );
}

/**
 * Check S3 / MinIO health via /minio/health/live or signed root bucket listing.
 */
export async function checkS3Health(
  config: S3Config
): Promise<{ configured: boolean; reachable: boolean; detail?: string }> {
  if (!isS3Configured(config)) {
    return { configured: false, reachable: false, detail: 'S3 non configuré' };
  }
  try {
    const res = await s3SignedFetch(config, 'GET', '/');
    if (res.ok) {
      return { configured: true, reachable: true };
    }
    return {
      configured: true,
      reachable: false,
      detail: `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      detail: err instanceof Error ? err.message : 'Unreachable',
    };
  }
}

/**
 * Idempotently create an S3 bucket (path-style PUT /<bucketName>).
 */
export async function ensureS3Bucket(
  config: S3Config,
  bucketName: string
): Promise<void> {
  if (!isS3Configured(config)) return;

  const headRes = await s3SignedFetch(config, 'HEAD', `/${bucketName}`);
  if (headRes.ok) return;

  const putRes = await s3SignedFetch(config, 'PUT', `/${bucketName}`);
  if (putRes.ok || putRes.status === 409) {
    return;
  }
  const text = await putRes.text().catch(() => '');
  throw new Error(`Failed to create S3 bucket "${bucketName}" (${putRes.status}): ${text}`);
}
