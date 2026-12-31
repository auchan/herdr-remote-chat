/** Where a link in an answer leads on the terminal's machine, or null if that isn't a file. */
export function fileOf(href: string): { path: string; line?: number } | null {
  let path = href;
  try {
    path = decodeURIComponent(href);
  } catch {
    // It has a % of its own.
  }
  // One letter is a drive.
  if (!path || path.startsWith("#") || (/^[a-z][a-z0-9+.-]+:(?!\d+(?::\d+)?$)/i.test(path) && !path.startsWith("file://"))) return null;
  const at = /(?:#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:(\d+)(?::\d+)?)$/.exec(path);
  if (!at) return { path: path.replace(/(\.\w+)[?#].*$/, "$1") };
  return { path: path.slice(0, at.index), line: Number(at[1] ?? at[2]) };
}

/** A path in a document is meant from the document's folder. */
export const inFolder = (folder: string, path: string) => (!folder || /^(?:[a-z]:|[\\/]|file:)/i.test(path) ? path : `${folder.replace(/[\\/]$/, "")}/${path}`);

export const fileUrl = (secret: string, name: string) => `/view/${secret}/${encodeURIComponent(name)}`;
