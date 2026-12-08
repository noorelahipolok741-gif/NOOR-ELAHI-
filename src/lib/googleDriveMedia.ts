import { isNoorNativeStorageAvailable, openNativeExternalUrl } from './noorStoragePlugin';

export type MediaAssetKind = 'pdf' | 'video';

export interface GoogleDriveUrls {
  fileId: string;
  primary: string;
  fallback: string;
  preview: string;
  view: string;
}

export interface DirectDownloadSpec {
  fileId: string | null;
  isGoogleDrive: boolean;
  primaryUrl: string | null;
  fallbackUrl: string | null;
  previewUrl: string | null;
  filename: string;
}

/**
 * Normalizes raw user/Firebase media strings cleanly without requiring any backend server.
 */
export function normalizeRawMediaUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:') || trimmed.startsWith('/')) {
    return trimmed;
  }

  let target = trimmed;
  if (/\s/.test(target)) {
    const match = target.match(
      /(?:https?:\/\/|drive\.google\.com\/|docs\.google\.com\/|drive\.usercontent\.google\.com\/)[^\s<>"']+/i
    );
    if (match?.[0]) {
      target = match[0].replace(/[.,;'">]+$/, '');
    }
  }

  const withProto = /^https?:\/\//i.test(target) ? target : `https://${target}`;
  try {
    const u = new URL(withProto);
    if (
      (u.hostname.includes('docs.google.com') || u.hostname.includes('drive.google.com')) &&
      (u.pathname.includes('/gview') || u.pathname.includes('/viewer'))
    ) {
      const inner = u.searchParams.get('url');
      if (inner && /^https?:\/\//i.test(inner)) {
        return normalizeRawMediaUrl(inner);
      }
    }
    if (u.pathname.toLowerCase().endsWith('/viewer.html') && u.searchParams.get('file')) {
      const innerFile = u.searchParams.get('file')!;
      if (/^https?:\/\//i.test(innerFile)) {
        return normalizeRawMediaUrl(innerFile);
      }
    }
    if (u.hostname.includes('dropbox.com')) {
      u.searchParams.delete('dl');
      u.searchParams.set('raw', '1');
      return u.toString();
    }
    if (u.hostname === 'github.com' && u.pathname.includes('/blob/')) {
      return `https://raw.githubusercontent.com${u.pathname.replace('/blob/', '/')}`;
    }
    if (u.hostname.includes('pixeldrain.com')) {
      const m = u.pathname.match(/^\/u\/([a-zA-Z0-9_-]+)/);
      if (m?.[1]) {
        return `https://pixeldrain.com/api/file/${m[1]}`;
      }
    }
    return u.toString();
  } catch {
    return withProto;
  }
}

/**
 * Extracts Google Drive FILE_ID from /file/d/FILE_ID/view, /d/FILE_ID, ?id=FILE_ID, etc.
 */
export function extractGoogleDriveFileId(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!trimmed) return null;

  const pathIdMatch =
    trimmed.match(/drive\.google\.com\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/docs\.google\.com\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/drive\.google\.com\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i);
  if (pathIdMatch?.[1]) return pathIdMatch[1];

  const queryIdMatch = trimmed.match(
    /(?:drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com)\/[^\s]*[?&]id=([a-zA-Z0-9_-]+)/i
  );
  if (queryIdMatch?.[1]) return queryIdMatch[1];

  try {
    const u = new URL(normalizeRawMediaUrl(trimmed));
    if (
      !u.hostname.includes('drive.google.com') &&
      !u.hostname.includes('docs.google.com') &&
      !u.hostname.includes('drive.usercontent.google.com')
    ) {
      return null;
    }
    if (u.pathname.includes('/folders/')) return null;
    const pMatch =
      u.pathname.match(/\/file(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]+)/) ||
      u.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (pMatch?.[1]) return pMatch[1];
    const idParam = u.searchParams.get('id');
    if (idParam && /^[a-zA-Z0-9_-]+$/.test(idParam)) return idParam;
    return null;
  } catch {
    return null;
  }
}

/**
 * Builds direct Google Drive download URLs (bypasses virus-scan confirm prompt when possible) + fallback.
 */
export function buildGoogleDriveDownloadUrls(fileId: string): GoogleDriveUrls {
  const cleanId = encodeURIComponent(fileId.trim());
  return {
    fileId: fileId.trim(),
    primary: `https://drive.usercontent.google.com/download?id=${cleanId}&export=download&confirm=t`,
    fallback: `https://drive.google.com/uc?export=download&id=${cleanId}`,
    preview: `https://drive.google.com/file/d/${cleanId}/preview`,
    view: `https://drive.google.com/file/d/${cleanId}/view`,
  };
}

/**
 * Preserves clean Bengali/English filenames and ensures the exact required extension (.pdf or .mp4).
 */
export function ensureCleanMediaFilename(
  rawName: string | undefined | null,
  kind: MediaAssetKind
): string {
  const fallbackBase = kind === 'pdf' ? 'document' : 'video';
  const cleaned = (rawName || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  const baseWithoutExt = (cleaned || fallbackBase).replace(/\.(pdf|mp4|mkv|webm|mov|m4v)$/i, '').trim();
  const safeBase = baseWithoutExt || fallbackBase;
  return kind === 'pdf' ? `${safeBase}.pdf` : `${safeBase}.mp4`;
}

/**
 * Resolves direct download URLs & sanitized filename for either PDF or Video without backend proxies.
 */
export function getDirectDownloadSpec(
  rawUrl: string | undefined | null,
  title: string | undefined | null,
  kind: MediaAssetKind
): DirectDownloadSpec {
  const filename = ensureCleanMediaFilename(title, kind);
  const trimmed = (rawUrl || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('#')) {
    return {
      fileId: null,
      isGoogleDrive: false,
      primaryUrl: null,
      fallbackUrl: null,
      previewUrl: null,
      filename,
    };
  }

  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) {
    const driveUrls = buildGoogleDriveDownloadUrls(fileId);
    return {
      fileId,
      isGoogleDrive: true,
      primaryUrl: driveUrls.primary,
      fallbackUrl: driveUrls.fallback,
      previewUrl: driveUrls.preview,
      filename,
    };
  }

  try {
    const normalized = normalizeRawMediaUrl(trimmed);
    if (!normalized || normalized.startsWith('/')) {
      return {
        fileId: null,
        isGoogleDrive: false,
        primaryUrl: null,
        fallbackUrl: null,
        previewUrl: null,
        filename,
      };
    }
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return {
        fileId: null,
        isGoogleDrive: false,
        primaryUrl: null,
        fallbackUrl: null,
        previewUrl: null,
        filename,
      };
    }
    if (u.hostname.includes('docs.google.com')) {
      const m = u.pathname.match(
        /\/(document|presentation|spreadsheets)(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]+)/
      );
      if (m?.[1] && m?.[2]) {
        const exportUrl =
          m[1] === 'presentation'
            ? `https://docs.google.com/presentation/d/${m[2]}/export/pdf`
            : `https://docs.google.com/${m[1]}/d/${m[2]}/export?format=pdf`;
        return {
          fileId: m[2],
          isGoogleDrive: true,
          primaryUrl: exportUrl,
          fallbackUrl: `https://docs.google.com/${m[1]}/d/${m[2]}/preview`,
          previewUrl: `https://docs.google.com/${m[1]}/d/${m[2]}/preview`,
          filename,
        };
      }
    }
    const direct = u.toString();
    return {
      fileId: null,
      isGoogleDrive: false,
      primaryUrl: direct,
      fallbackUrl: null,
      previewUrl: direct,
      filename,
    };
  } catch {
    return {
      fileId: null,
      isGoogleDrive: false,
      primaryUrl: null,
      fallbackUrl: null,
      previewUrl: null,
      filename,
    };
  }
}

function triggerWebExternalWindow(url: string, filename?: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const winSystem = window.open(url, '_system', 'noopener,noreferrer');
    if (winSystem) return true;
  } catch {
    // Ignore _system popup block
  }
  try {
    const winBlank = window.open(url, '_blank', 'noopener,noreferrer');
    if (winBlank) return true;
  } catch {
    // Ignore _blank popup block
  }
  if (typeof document === 'undefined') return false;
  try {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    if (filename) {
      a.download = filename;
    }
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens direct download URL in external Android browser / system download handler without stalling WebView.
 */
export async function openExternalDownloadUrl(
  primaryUrl: string,
  fallbackUrl?: string | null,
  filename?: string
): Promise<{ opened: boolean; usedFallback: boolean }> {
  const cleanPrimary = (primaryUrl || '').trim();
  const cleanFallback = (fallbackUrl || '').trim();
  if (!cleanPrimary) {
    return { opened: false, usedFallback: false };
  }

  if (isNoorNativeStorageAvailable()) {
    const nativePrimary = await openNativeExternalUrl(cleanPrimary);
    if (nativePrimary) {
      return { opened: true, usedFallback: false };
    }
    if (cleanFallback) {
      const nativeFallback = await openNativeExternalUrl(cleanFallback);
      if (nativeFallback) {
        return { opened: true, usedFallback: true };
      }
    }
  }

  if (triggerWebExternalWindow(cleanPrimary, filename)) {
    return { opened: true, usedFallback: false };
  }
  if (cleanFallback && triggerWebExternalWindow(cleanFallback, filename)) {
    return { opened: true, usedFallback: true };
  }
  return { opened: false, usedFallback: false };
}
