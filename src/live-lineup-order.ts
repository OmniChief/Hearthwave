/**
 * Preferred Live channel title sequence supplied by the user.
 * Decorative # characters in provider titles are ignored for matching.
 * Channels not listed here follow the preferred titles within their existing
 * country and genre sections. XMLTV remains the guide-data source.
 */
export const liveLineupOrder = [
  "UK GENERAL HEVC/4K",
  "UK GENERAL HEVC/HD",
  "GENERAL HD/4K",
  "[UK] COOKING",
  "[UK] GENERAL",
  "[UK] GENERAL SD",
  "[UK] LOCALS",
  "[UK] SCOTLAND",
  "COOKING",
  "GENERAL FHD",
  "GENERAL HEVC",
  "GENERAL SD"
] as const;
