import { pathSegments } from "./mediaPath";

/** The file at exactly `segments` below `dir`, or null. */
async function tryPath(
  dir: FileSystemDirectoryHandle,
  segments: string[],
): Promise<File | null> {
  try {
    let current: FileSystemDirectoryHandle = dir;
    for (let i = 0; i < segments.length - 1; i++) {
      current = await current.getDirectoryHandle(segments[i], { create: false });
    }
    const fh = await current.getFileHandle(segments[segments.length - 1], { create: false });
    return await fh.getFile();
  } catch {
    return null;
  }
}

async function findByBasename(
  dir: FileSystemDirectoryHandle,
  name: string,
  depth: number,
): Promise<File | null> {
  if (depth < 0) return null;
  for await (const [entryName, entry] of dir) {
    if (entry.kind === "file" && entryName.toLowerCase() === name.toLowerCase()) {
      return await (entry as FileSystemFileHandle).getFile();
    }
    if (entry.kind === "directory" && depth > 0) {
      const found = await findByBasename(entry as FileSystemDirectoryHandle, name, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

/** Find a stored `FILE` value in the chosen media folder. The value is often
 *  an absolute path from another machine (`D:\…\Rodoslovje\04_viri\…\a.jpg`)
 *  while the folder is some directory along it, so every path suffix is tried,
 *  longest first — that finds a file at any depth as long as the folder keeps
 *  the stored layout. Only then comes the search by bare filename, which is
 *  bounded to two levels of subfolders (it has to list every directory). */
export async function findInDirectory(
  dir: FileSystemDirectoryHandle,
  filePath: string,
): Promise<File | null> {
  const segments = pathSegments(filePath);
  if (segments.length === 0) return null;
  for (let i = 0; i < segments.length; i++) {
    const file = await tryPath(dir, segments.slice(i));
    if (file) return file;
  }
  return findByBasename(dir, segments[segments.length - 1], 2);
}
