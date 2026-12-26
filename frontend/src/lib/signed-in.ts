// Remembered in this browser, so that a session that ended can be told from never having signed in. The server cannot:
// an old session cookie is simply no longer sent.
const SIGNED_IN_KEY = "it-hub-signed-in";

export function noteSignedIn(): void {
  try {
    localStorage.setItem(SIGNED_IN_KEY, "1");
  } catch {
    // Private mode: only the sentence on the sign-in page is lost.
  }
}

export function forgetSignedIn(): void {
  try {
    localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    // As above.
  }
}

function wasSignedIn(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === "1";
  } catch {
    return false;
  }
}

// Where to send someone the server no longer knows: the sign-in page, saying why when there is something to say.
export function buildSignInAddress(currentPath: string, code?: string): string {
  const reason = code === "account_disabled" ? "&disabled=1" : wasSignedIn() ? "&ended=1" : "";
  return `/login?next=${encodeURIComponent(currentPath)}${reason}`;
}
