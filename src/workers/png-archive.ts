const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

/** The PNGs are already compressed, so ZIP stores them as-is. */
export class PngArchive {
  private readonly parts: BlobPart[] = [];
  private readonly directory: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;

  async add(blob: Blob): Promise<void> {
    const name = new TextEncoder().encode(`part-${String(this.directory.length + 1).padStart(3, '0')}.png`);
    const local = new Uint8Array(30 + name.length);
    const central = new Uint8Array(46 + name.length);
    if (this.offset + local.length + blob.size > 0xffffffff || this.directory.length === 0xffff)
      throw new Error('The split PNG archive is too large. Choose a shorter crop.');

    let crc = 0xffffffff;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    crc ^= 0xffffffff;

    const header = new DataView(local.buffer);
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 0x21, true); // 1980-01-01 in DOS date format.
    header.setUint32(14, crc, true);
    header.setUint32(18, blob.size, true);
    header.setUint32(22, blob.size, true);
    header.setUint16(26, name.length, true);
    local.set(name, 30);

    const entry = new DataView(central.buffer);
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    central.set(local.subarray(4, 28), 6);
    entry.setUint32(42, this.offset, true);
    central.set(name, 46);
    this.parts.push(local, blob);
    this.directory.push(central);
    this.offset += local.length + blob.size;
  }

  finish(): Blob {
    const size = this.directory.reduce((total, entry) => total + entry.length, 0);
    const count = this.directory.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, count, true);
    end.setUint16(10, count, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.directory, end.buffer], { type: 'application/zip' });
  }
}
