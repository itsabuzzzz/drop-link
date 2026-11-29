export const GITHUB_REPO_SLUG = 'itsabuzzzz/Drop-link-';
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO_SLUG}/releases`;
export const GITHUB_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPO_SLUG}/releases/latest`;

export interface AndroidReleaseInfo {
  status: 'loading' | 'available' | 'unpublished' | 'error';
  tagName: string | null;
  releaseTitle: string | null;
  releaseUrl: string;
  apkUrl: string | null;
  apkName: string | null;
  apkSizeBytes: number | null;
  sha256: string | null;
  message: string;
}

interface GitHubAssetPayload {
  name?: unknown;
  size?: unknown;
  browser_download_url?: unknown;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  body?: unknown;
  draft?: unknown;
  assets?: unknown;
}

export function extractSha256FromReleaseBody(body: string | null | undefined): string | null {
  if (!body) return null;
  const match = body.match(/\b([a-fA-F0-9]{64})\b/);
  return match ? match[1].toLowerCase() : null;
}

export function parseGitHubReleasePayload(payload: unknown): AndroidReleaseInfo {
  if (!payload || typeof payload !== 'object') {
    return {
      status: 'unpublished',
      tagName: null,
      releaseTitle: null,
      releaseUrl: GITHUB_RELEASES_PAGE_URL,
      apkUrl: null,
      apkName: null,
      apkSizeBytes: null,
      sha256: null,
      message: 'No published Android APK release found on GitHub Releases yet.'
    };
  }

  const data = payload as GitHubReleasePayload;
  if (data.draft === true) {
    return {
      status: 'unpublished',
      tagName: null,
      releaseTitle: null,
      releaseUrl: GITHUB_RELEASES_PAGE_URL,
      apkUrl: null,
      apkName: null,
      apkSizeBytes: null,
      sha256: null,
      message: 'Latest GitHub Release is still a draft.'
    };
  }

  const tagName = typeof data.tag_name === 'string' && data.tag_name.trim() ? data.tag_name.trim() : null;
  const releaseTitle =
    typeof data.name === 'string' && data.name.trim() ? data.name.trim() : tagName;
  const releaseUrl =
    typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/')
      ? data.html_url
      : GITHUB_RELEASES_PAGE_URL;
  const body = typeof data.body === 'string' ? data.body : '';
  const sha256 = extractSha256FromReleaseBody(body);

  const assets = Array.isArray(data.assets) ? (data.assets as GitHubAssetPayload[]) : [];
  const apkAsset = assets.find((asset) => {
    const name = typeof asset?.name === 'string' ? asset.name.toLowerCase() : '';
    const url = typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : '';
    return name.endsWith('.apk') && url.startsWith('https://github.com/');
  });

  if (!apkAsset || typeof apkAsset.browser_download_url !== 'string') {
    return {
      status: 'unpublished',
      tagName,
      releaseTitle,
      releaseUrl,
      apkUrl: null,
      apkName: null,
      apkSizeBytes: null,
      sha256,
      message: 'Release found on GitHub, but no verified .apk attachment is published yet.'
    };
  }

  return {
    status: 'available',
    tagName,
    releaseTitle,
    releaseUrl,
    apkUrl: apkAsset.browser_download_url,
    apkName: typeof apkAsset.name === 'string' ? apkAsset.name : 'DropLink.apk',
    apkSizeBytes: typeof apkAsset.size === 'number' && apkAsset.size > 0 ? apkAsset.size : null,
    sha256,
    message: `Verified GitHub Release ${tagName ?? ''} ready for Android 7.0+ (API 24+).`.trim()
  };
}

export async function fetchLatestAndroidRelease(): Promise<AndroidReleaseInfo> {
  try {
    const response = await fetch(GITHUB_LATEST_RELEASE_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store'
    });

    if (response.status === 404) {
      return {
        status: 'unpublished',
        tagName: null,
        releaseTitle: null,
        releaseUrl: GITHUB_RELEASES_PAGE_URL,
        apkUrl: null,
        apkName: null,
        apkSizeBytes: null,
        sha256: null,
        message: 'No GitHub Release APK has been published yet. Open GitHub Releases to check status.'
      };
    }

    if (!response.ok) {
      return {
        status: 'error',
        tagName: null,
        releaseTitle: null,
        releaseUrl: GITHUB_RELEASES_PAGE_URL,
        apkUrl: null,
        apkName: null,
        apkSizeBytes: null,
        sha256: null,
        message: `Could not verify latest GitHub Release (HTTP ${response.status}).`
      };
    }

    const json = (await response.json()) as unknown;
    return parseGitHubReleasePayload(json);
  } catch {
    return {
      status: 'error',
      tagName: null,
      releaseTitle: null,
      releaseUrl: GITHUB_RELEASES_PAGE_URL,
      apkUrl: null,
      apkName: null,
      apkSizeBytes: null,
      sha256: null,
      message: 'Offline or unable to reach GitHub Releases right now.'
    };
  }
}
