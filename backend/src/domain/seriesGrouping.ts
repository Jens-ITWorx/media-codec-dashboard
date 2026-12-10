const SERIES_ID_PREFIX = "series:";
const SERIES_GROUP_KEY_PATTERN = /^v1:sonarr:([a-z0-9][a-z0-9-]*):([1-9][0-9]*|legacy-media-[1-9][0-9]*)$/;
const INVALID_SERIES_GROUP_KEY = "v1:sonarr:invalid:legacy-media-0";

export type SeriesIdentityInput = {
  instanceId: string;
  mediaId: number;
  seriesExternalId?: string | null;
};

export function getSeriesGroupKey(input: SeriesIdentityInput): string {
  const identity = input.seriesExternalId?.trim()
    ? input.seriesExternalId.trim()
    : `legacy-media-${input.mediaId}`;

  return `v1:sonarr:${input.instanceId}:${identity}`;
}

export function isSeriesGroupKey(value: string): boolean {
  return SERIES_GROUP_KEY_PATTERN.test(value);
}

export function getSeriesIdFromGroupKey(groupKey: string): string {
  if (!isSeriesGroupKey(groupKey)) {
    throw new Error(`Invalid series group key: ${groupKey}`);
  }

  return `${SERIES_ID_PREFIX}${groupKey}`;
}

export function getSeriesGroupKeyFromId(seriesId: string): string {
  const groupKey = seriesId.startsWith(SERIES_ID_PREFIX)
    ? seriesId.slice(SERIES_ID_PREFIX.length)
    : "";

  return isSeriesGroupKey(groupKey) ? groupKey : INVALID_SERIES_GROUP_KEY;
}
