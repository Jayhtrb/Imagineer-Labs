/**
 * Cloudflare R2 storage client.
 *
 * R2 is S3-compatible with zero egress fees — ideal for serving large files
 * (video renders, voice audio, images) to end users without bandwidth costs.
 *
 * Required env vars (set in each service that imports this):
 *   CLOUDFLARE_R2_ACCOUNT_ID       — Cloudflare account ID
 *   CLOUDFLARE_R2_ACCESS_KEY_ID    — R2 API token (Access Key ID)
 *   CLOUDFLARE_R2_SECRET_ACCESS_KEY — R2 API token (Secret Access Key)
 *   CLOUDFLARE_R2_BUCKET           — bucket name (e.g. "imagineer-assets")
 *   CLOUDFLARE_R2_PUBLIC_URL       — optional public bucket base URL
 *                                    (e.g. "https://assets.imagineer.app")
 *                                    When set, getPublicUrl() returns direct
 *                                    links with no expiry instead of signed URLs.
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  type PutObjectCommandInput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Optional public base URL for the bucket (no trailing slash). */
  publicUrl?: string;
}

function loadConfig(env: NodeJS.ProcessEnv = process.env): R2Config {
  const accountId = env.CLOUDFLARE_R2_ACCOUNT_ID;
  const accessKeyId = env.CLOUDFLARE_R2_ACCESS_KEY_ID;
  const secretAccessKey = env.CLOUDFLARE_R2_SECRET_ACCESS_KEY;
  const bucket = env.CLOUDFLARE_R2_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(
      "Missing Cloudflare R2 configuration. " +
        "Set CLOUDFLARE_R2_ACCOUNT_ID, CLOUDFLARE_R2_ACCESS_KEY_ID, " +
        "CLOUDFLARE_R2_SECRET_ACCESS_KEY and CLOUDFLARE_R2_BUCKET.",
    );
  }
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl: env.CLOUDFLARE_R2_PUBLIC_URL || undefined,
  };
}

function makeClient(config: R2Config): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

// Lazily created client per process — avoids reconstructing on every call.
let _client: S3Client | null = null;
let _config: R2Config | null = null;

function getClient(): { client: S3Client; config: R2Config } {
  if (!_client || !_config) {
    _config = loadConfig();
    _client = makeClient(_config);
  }
  return { client: _client, config: _config };
}

export interface UploadOptions {
  contentType?: string;
  /** If true, overwrite an existing object at this key. */
  upsert?: boolean;
}

/** Uploads a Buffer or Uint8Array to R2. Returns the object key. */
export async function uploadToR2(
  key: string,
  body: Buffer | Uint8Array,
  options: UploadOptions = {},
): Promise<string> {
  const { client, config } = getClient();
  const input: PutObjectCommandInput = {
    Bucket: config.bucket,
    Key: key,
    Body: body,
    ContentType: options.contentType,
    ContentLength: body.byteLength,
  };
  await client.send(new PutObjectCommand(input));
  return key;
}

/** Downloads an object from R2 as a Buffer. */
export async function downloadFromR2(key: string): Promise<Buffer> {
  const { client, config } = getClient();
  const response = await client.send(
    new GetObjectCommand({ Bucket: config.bucket, Key: key }),
  );
  if (!response.Body) throw new Error(`R2: empty response for key "${key}"`);
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Returns a presigned URL valid for `expiresInSeconds` (default 1 hour). */
export async function getR2SignedUrl(
  key: string,
  expiresInSeconds = 3600,
): Promise<string> {
  const { client, config } = getClient();
  if (config.publicUrl) return `${config.publicUrl}/${key}`;
  const command = new GetObjectCommand({ Bucket: config.bucket, Key: key });
  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

/**
 * Batch presigned URLs. Returns a map of key → URL.
 * Uses public URL when configured (no signing needed).
 */
export async function getR2SignedUrls(
  keys: string[],
  expiresInSeconds = 3600,
): Promise<Map<string, string>> {
  const { client, config } = getClient();
  const entries = await Promise.all(
    keys.map(async (key) => {
      let url: string;
      if (config.publicUrl) {
        url = `${config.publicUrl}/${key}`;
      } else {
        const command = new GetObjectCommand({ Bucket: config.bucket, Key: key });
        url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
      }
      return [key, url] as const;
    }),
  );
  return new Map(entries);
}

/** Returns the public URL for a key (requires CLOUDFLARE_R2_PUBLIC_URL to be set). */
export function getR2PublicUrl(key: string): string {
  const { config } = getClient();
  if (!config.publicUrl)
    throw new Error("CLOUDFLARE_R2_PUBLIC_URL is not set — use getR2SignedUrl instead.");
  return `${config.publicUrl}/${key}`;
}
