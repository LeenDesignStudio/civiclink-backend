import { USER_AGENT, type HttpFetcher } from './types.js';

/**
 * Public-domain congressional portraits from the unitedstates project. theunitedstates.io stopped
 * resolving; the same files are served from GitHub Pages. The frontend allows any https image host.
 */
export const CONGRESS_PHOTO_HOST = 'unitedstates.github.io';

export const CONGRESS_PHOTO_ORIGIN = 'https://unitedstates.github.io';

/**
 * State portraits use the https URL in the Open States `image` column.
 * That host is not fixed. Documented so the frontend can allow it the same way.
 */
export const OPENSTATES_IMAGE_NOTE =
  'Open States image URLs are the https value of the CSV image column. Allow those hosts in next.config images.remotePatterns and CSP img-src.';

export type StoredPhotoStatus = 'NONE' | 'OK' | 'BROKEN';

export function congressPhotoUrl(bioguide: string): string | null {
  if (!/^[A-Za-z0-9]{1,16}$/.test(bioguide)) return null;
  return `${CONGRESS_PHOTO_ORIGIN}/images/congress/225x275/${bioguide}.jpg`;
}

/** https only. Anything else is unpublished. */
export function httpsPhotoUrl(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (!text || text.length > 2048) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export interface CheckedPhoto {
  photoUrl: string | null;
  photoStatus: StoredPhotoStatus;
  /** The host did not answer, so the image was not checked. */
  unreachable?: boolean;
}

/**
 * HEAD the image. 2xx is kept. 405/501 means the host does not implement HEAD, so the URL is kept.
 * 429 means the host is throttling us, not that the image is gone: one retry, then the URL is kept
 * with status NONE so the next check decides.
 * A host that does not answer, refuses (403), or fails (5xx) leaves the URL kept with status NONE.
 * Only a missing image (404 or 410) is stored as BROKEN with a null URL.
 * When the fetcher cannot HEAD, the https URL is kept and the status stays NONE until a source run checks it.
 */
export async function checkPhoto(
  fetch: HttpFetcher,
  value: string | null,
  retryDelayMs = 2_000,
): Promise<CheckedPhoto> {
  const photoUrl = httpsPhotoUrl(value);
  if (!photoUrl) return { photoUrl: null, photoStatus: 'NONE' };
  const head = fetch.head?.bind(fetch);
  if (!head) return { photoUrl, photoStatus: 'NONE' };
  const statusOf = async (): Promise<number> => {
    try {
      const response = await head(photoUrl, {
        timeoutMs: 8_000,
        headers: { 'user-agent': USER_AGENT },
      });
      return response.status;
    } catch {
      return 0;
    }
  };
  let status = await statusOf();
  if (status === 429) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    status = await statusOf();
  }
  if ((status >= 200 && status < 300) || status === 405 || status === 501) {
    return { photoUrl, photoStatus: 'OK' };
  }
  // No answer at all (timeout, refused, blocked from this network) says nothing about the image.
  if (status === 0) return { photoUrl, photoStatus: 'NONE', unreachable: true };
  // Only "not found" and "gone" say the image is missing. A refusal (403 from a firewall that blocks
  // a server's network), throttling, or an outage (5xx) does not, so the URL is kept for the next check.
  if (status === 404 || status === 410) return { photoUrl: null, photoStatus: 'BROKEN' };
  return { photoUrl, photoStatus: 'NONE' };
}
