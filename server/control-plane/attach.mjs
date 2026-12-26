// A file a connected app passes on to a member (ADR-0359): given as text, as
// base64, or as a path on this computer. A path is read here with the person's
// own rights, so what may be read is narrow: a normal file under their home or
// the temporary folder, never a hidden folder and never a file that usually
// holds secrets. The app asking may itself have been misled.
import { lstat, readFile, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, relative, sep } from 'node:path';
import { ATTACHMENT_LIMIT_BYTES, attachmentMime } from '../../src/lib/attachments.js';
import { isPrivateFile } from '../git/private-files.mjs';

const refuse = (message) => { throw new Error(message); };

export async function fileToAttach({ name, path, text, content_base64: base64 }, { home = homedir(), temporary = tmpdir() } = {}) {
  if ([path, text, base64].filter((value) => value !== undefined).length !== 1) refuse('Pass exactly one of path, text or content_base64.');
  if (path === undefined) {
    if (!name) refuse('Give the file a name with its extension, such as screenshot.png.');
    if (base64 !== undefined && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(base64)) refuse('content_base64 is not valid base64.');
    const bytes = text !== undefined ? Buffer.from(text, 'utf8') : Buffer.from(base64, 'base64');
    if (!bytes.length) refuse('The file is empty.');
    if (bytes.length > ATTACHMENT_LIMIT_BYTES) refuse('The file is larger than 25 MB.');
    return { name: basename(name), mime: attachmentMime(name), bytes };
  }
  if (!isAbsolute(path)) refuse('Give the full path to the file.');
  const real = await realpath(path).catch(() => refuse('There is no file at that path.'));
  const within = async (root) => { const diff = relative(await realpath(root).catch(() => root), real); return diff && !isAbsolute(diff) && diff !== '..' && !diff.startsWith(`..${sep}`) ? diff : ''; };
  const below = await within(home) || await within(temporary);
  if (!below) refuse('Only files in the person\'s home or temporary folder can be attached.');
  if (below.split(sep).some((part) => part.startsWith('.')) || below.split(sep)[0] === 'Library' || isPrivateFile(real)) refuse('This file is private to the person\'s computer and is not attached.');
  const info = await lstat(real);
  if (!info.isFile()) refuse('Only a file can be attached, not a folder.');
  if (!info.size) refuse('The file is empty.');
  if (info.size > ATTACHMENT_LIMIT_BYTES) refuse('The file is larger than 25 MB.');
  return { name: basename(name || real), mime: attachmentMime(name || real), bytes: await readFile(real) };
}
