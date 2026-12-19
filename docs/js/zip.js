// Minimal streaming zip reader. Reads only the central directory up front and
// then each entry on demand via Blob.slice, so a large clip pack never has to
// sit in memory at once. Stored entries are sliced directly; deflated entries
// go through the built-in DecompressionStream('deflate-raw').

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;
const MAX32 = 0xffffffff;

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

const u64 = (dv, o) => Number(dv.getBigUint64(o, true));

/** List the entries of a zip Blob/File. */
export async function readZipEntries(blob) {
  const tailLen = Math.min(blob.size, 22 + 65535);
  const tailStart = blob.size - tailLen;
  const tail = await view(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end-of-directory record found)');

  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);

  if (cdOffset === MAX32 || cdSize === MAX32 || count === 0xffff) {
    const locAt = eocd - 20;
    if (locAt < 0 || tail.getUint32(locAt, true) !== SIG_EOCD64_LOC) throw new Error('Broken zip64 archive');
    const eocd64Offset = u64(tail, locAt + 8);
    const z = await view(blob, eocd64Offset, eocd64Offset + 56);
    if (z.getUint32(0, true) !== SIG_EOCD64) throw new Error('Broken zip64 archive');
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOffset = u64(z, 48);
  }

  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const utf8 = new TextDecoder('utf-8');
  const entries = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (cd.getUint32(p, true) !== SIG_CEN) throw new Error('Corrupt zip central directory');
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let compSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    const name = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));

    // zip64 extra field: values present only for fields that were 0xFFFFFFFF.
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = cd.getUint16(e, true);
      const len = cd.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === MAX32) { size = u64(cd, q); q += 8; }
        if (compSize === MAX32) { compSize = u64(cd, q); q += 8; }
        if (offset === MAX32) { offset = u64(cd, q); q += 8; }
      }
      e += 4 + len;
    }

    entries.push({
      name,
      dir: name.endsWith('/'),
      method,
      encrypted: (flags & 1) === 1,
      compSize,
      size,
      offset,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Get one entry's uncompressed content as a Blob. */
export async function readZipEntry(blob, entry, type = '') {
  if (entry.encrypted) throw new Error(`${entry.name} is encrypted`);
  const loc = await view(blob, entry.offset, entry.offset + 30);
  if (loc.getUint32(0, true) !== SIG_LOC) throw new Error(`Corrupt zip entry ${entry.name}`);
  const start = entry.offset + 30 + loc.getUint16(26, true) + loc.getUint16(28, true);
  const raw = blob.slice(start, start + entry.compSize);
  if (entry.method === 0) return new Blob([raw], { type });
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip compressed files; please update it or import the clips as files');
    const out = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    return type ? new Blob([out], { type }) : out;
  }
  throw new Error(`${entry.name}: unsupported zip compression method ${entry.method}`);
}
