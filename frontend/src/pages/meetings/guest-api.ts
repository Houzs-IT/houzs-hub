export async function callGuestApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/public/meetings${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  let body: (T & { error?: string }) | null = null;
  try {
    body = (await response.json()) as T & { error?: string };
  } catch {
    // Not JSON (a gateway page): a failure, never an empty result.
  }
  // A guest has no IT to tell and no menu, so anything that is not a sentence from the booking page stays general.
  if (!response.ok || !body) throw new Error(body?.error?.includes(" ") ? body.error : "Something went wrong. Please try again.");
  return body;
}
