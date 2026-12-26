/**
 * Which page loads the service worker answers with the app shell (`index.html`) when offline:
 * every app route, and none of the server's own paths, whose answers are files, data or another
 * program's pages. The shell itself is the same static file for everyone, so it carries no one's
 * data. Imported by the worker: nothing here may pull in app code.
 */
export const SERVER_PATHS: ReadonlyArray<RegExp> = [
  /^\/api(\/|$)/,
  /^\/hooks(\/|$)/,
  /^\/components(\/|$)/,
  /^\/files(\/|$)/,
  /^\/ical(\/|$)/,
  /^\/assets(\/|$)/,
  /^\/(collab|rpc|healthz|readyz)$/,
  /^\/sw\.js$/,
]

/** Whether a page load of `pathname` is an app route the shell can show. */
export const isAppRoute = (pathname: string): boolean =>
  !SERVER_PATHS.some((pattern) => pattern.test(pathname))
