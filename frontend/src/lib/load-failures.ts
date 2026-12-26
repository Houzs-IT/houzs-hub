// What the open page asked for and did not get. components/LoadNotice.tsx reads it, so an empty
// list is never left looking like "there is nothing".
const failedReads = new Set<string>(); // "<page> <address>"
const watchers = new Set<() => void>();

const tellWatchers = (): void => watchers.forEach((watcher) => watcher());

export function noteRead(page: string, address: string, isLoaded: boolean): void {
  const failedRead = `${page} ${address.split("?")[0]}`;
  if (isLoaded ? !failedReads.delete(failedRead) : failedReads.has(failedRead)) return;
  if (!isLoaded) failedReads.add(failedRead);
  tellWatchers();
}

export const hasFailedReads = (page: string): boolean => [...failedReads].some((failedRead) => failedRead.startsWith(`${page} `));

export function forgetPage(page: string): void {
  const forgotten = [...failedReads].filter((failedRead) => failedRead.startsWith(`${page} `));
  forgotten.forEach((failedRead) => failedReads.delete(failedRead));
  if (forgotten.length) tellWatchers();
}

export function watchReads(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

// `background` marks a check the page did not ask for (bell, badges).
export type ReadInit = RequestInit & { background?: boolean };

const currentPage = (): string => (typeof location === "undefined" ? "" : location.pathname);

// The page speed meter listens here, to know while the open page is still waiting.
let startRequest: (() => () => void) | null = null;
export function watchRequests(starter: () => () => void): void {
  startRequest = starter;
}

// The answer has only arrived once its body is read, and a long list takes a while on a phone.
function endAfterBody(response: Response, endRequest: () => void): void {
  let isBodyRead = false;
  for (const reader of ["json", "text"] as const) {
    const readBody = response[reader].bind(response);
    response[reader] = () => {
      isBodyRead = true;
      return readBody().finally(endRequest);
    };
  }
  // Callers read the body at once. One that never does must not leave the page waiting.
  setTimeout(() => isBodyRead || endRequest(), 0);
}

// fetch, noting a read that never arrived. A refusal is an answer, so it does not count.
export async function fetchNoted(address: string, init?: ReadInit): Promise<Response> {
  const { background: isBackground, ...requestInit } = init ?? {};
  const isWatched = !isBackground && (requestInit.method ?? "GET") === "GET";
  const page = currentPage();
  const note = (isLoaded: boolean) => {
    // A failure that lands after the person has moved on is not a hole in what they see now.
    if (isWatched && (isLoaded || currentPage() === page)) noteRead(page, address, isLoaded);
  };
  const endRequest = isWatched && startRequest ? startRequest() : null;
  try {
    const response = await fetch(address, requestInit);
    note(response.status < 500 && response.status !== 429);
    if (endRequest) endAfterBody(response, endRequest);
    return response;
  } catch (error) {
    endRequest?.();
    if (!requestInit.signal?.aborted) note(false);
    throw error;
  }
}
