export type PrintClaimError = "PRINT_IN_PROGRESS" | "PRINT_FAILED";

/** Another device holds the live print claim: tell staff to wait instead of reporting a failed print. */
export function printClaimError(
  status: number,
  code?: string,
): PrintClaimError {
  return status === 409 && code === "PRINT_IN_PROGRESS"
    ? "PRINT_IN_PROGRESS"
    : "PRINT_FAILED";
}

export function printErrorCode(error: unknown): PrintClaimError {
  return error instanceof Error && error.message === "PRINT_IN_PROGRESS"
    ? "PRINT_IN_PROGRESS"
    : "PRINT_FAILED";
}
