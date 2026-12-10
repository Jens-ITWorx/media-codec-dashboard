import type { DashboardItem } from "./types";

export function getDisplayTitle(item: Pick<DashboardItem, "mediaType" | "secondaryTitle" | "title">): string {
  if (item.mediaType === "movie" && item.secondaryTitle?.trim()) {
    return `${item.title} (${item.secondaryTitle.trim()})`;
  }

  return item.title;
}
