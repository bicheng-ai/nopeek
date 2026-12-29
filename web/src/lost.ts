/** A file of the page or of the SDK that did not download. The SDK keeps that failure for good ("Retry is not supported"). */
export const filePartLost = (e: unknown): boolean =>
  e instanceof Error &&
  (/dynamically imported module|importing a module script failed/i.test(e.message) || filePartLost(e.cause));
