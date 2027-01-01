/**
 * Chunked in-memory byte storage for assembling muxed video output into a Blob
 * without hitting single ArrayBuffer allocation limits.
 */
class InMemoryStorage {
  private readonly chunkSize: number;
  private chunks = new Map<number, Uint8Array>();
  private totalSize = 0;

  constructor(chunkSize = 10 * 1024 * 1024) {
    this.chunkSize = chunkSize;
  }

  write(data: Uint8Array, position: number): void {
    this.totalSize = Math.max(this.totalSize, position + data.byteLength);

    const startChunk = Math.floor(position / this.chunkSize);
    const endChunk = Math.floor((position + data.byteLength - 1) / this.chunkSize);

    for (let idx = startChunk; idx <= endChunk; idx++) {
      const chunkStart = idx * this.chunkSize;
      const chunkEnd = chunkStart + this.chunkSize;

      const overlapStart = Math.max(position, chunkStart);
      const overlapEnd = Math.min(position + data.byteLength, chunkEnd);
      const overlapSize = overlapEnd - overlapStart;
      if (overlapSize <= 0) continue;

      let chunk = this.chunks.get(idx);
      if (!chunk) {
        chunk = new Uint8Array(this.chunkSize);
        this.chunks.set(idx, chunk);
      }

      chunk.set(
        data.subarray(overlapStart - position, overlapStart - position + overlapSize),
        overlapStart - chunkStart
      );
    }
  }

  get size(): number {
    return this.totalSize;
  }

  toBlob(type = 'video/mp4'): Blob {
    if (this.chunks.size === 0 || this.totalSize === 0) {
      return new Blob([], { type });
    }

    const indices = Array.from(this.chunks.keys()).sort((a, b) => a - b);
    const parts: BlobPart[] = [];

    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const chunk = this.chunks.get(idx)!;
      const chunkStart = idx * this.chunkSize;
      const validLength = Math.min(this.chunkSize, this.totalSize - chunkStart);

      if (validLength < this.chunkSize) {
        parts.push(chunk.slice(0, validLength) as unknown as ArrayBuffer);
      } else {
        parts.push(chunk as unknown as ArrayBuffer);
      }
    }

    return new Blob(parts, { type });
  }

  dispose(): void {
    this.chunks.clear();
    this.totalSize = 0;
  }
}

export default InMemoryStorage;

