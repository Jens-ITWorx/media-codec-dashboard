/**
 * Narrows a media lookup to the rows a caller actually needs.
 *
 * Reading the whole library to find a handful of items costs roughly a second
 * of blocked event loop on a production-sized database, so every call site that
 * knows which rows it wants passes a selector instead.
 */
export type MediaSelector = {
  ids?: readonly number[];
  status?: string;
};
