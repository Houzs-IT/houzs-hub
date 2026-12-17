import { joinPieces } from "./text-file-scrub.ts";

const CHUNK_BYTES = 1024 * 1024;

// Output built by copying into 1 MB chunks: a file of many small pieces holds a few chunks, not one view per piece.
export class ByteBuilder {
  private readonly chunks: Uint8Array[] = [];
  private current = new Uint8Array(CHUNK_BYTES);
  private used = 0;

  append(bytes: Uint8Array): void {
    for (let from = 0; from < bytes.length; ) {
      if (this.used === this.current.length) {
        this.chunks.push(this.current);
        this.current = new Uint8Array(CHUNK_BYTES);
        this.used = 0;
      }
      const count = Math.min(bytes.length - from, this.current.length - this.used);
      this.current.set(bytes.subarray(from, from + count), this.used);
      this.used += count;
      from += count;
    }
  }

  finish(): Uint8Array {
    return joinPieces([...this.chunks, this.current.subarray(0, this.used)]);
  }
}
