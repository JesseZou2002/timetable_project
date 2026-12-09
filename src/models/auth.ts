/** Username released by UBC after server-side verification, never a client input. */
export interface CwlUser {
  cwlUsername: string;
}

/** CWL identity for this app is separate from a Workday browser session. */
export type AuthStatus = {
  workdayLoginUrl: string;
  cwlLoginAvailable: boolean;
} & (
  | { authenticated: false; user: null }
  | { authenticated: true; user: CwlUser }
);
