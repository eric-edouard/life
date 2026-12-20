/** One asset of the feed, Velopack's own shape: a Full package, or a Delta against one already on this PC. */
export interface FeedAsset {
  FileName: string;
  PackageId: string;
  ReleaseNotes?: string;
  RollbackShape?: string;
  SHA256: string;
  Size: number;
  Type: string;
  Version: string;
}
