/** A newly published claim receipt. It reserves scope in this store only; it is not an authority grant. */
export type AssignmentDispatchClaim = Readonly<{
  assignmentId: string;
  claimSha256: string;
  dispatchId: string;
  planSha256: string;
  realm: string;
  sequence: number;
  storeId: string;
  workerId: string;
}>;
