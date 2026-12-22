export const FILE_SCANNER = Symbol('FILE_SCANNER');

export type ScanResult = {
  clean: boolean;
  infected: boolean;
  bytesScanned: number;
  sha256: string;
  signature: string | null;
};

/**
 * Provider-neutral contract for streaming malware scanners.
 * Implementations must fail closed when scanning cannot be completed.
 */
export interface FileScanner {
  isConfigured(): boolean;
  checkConnection(): Promise<void>;
  scan(stream: AsyncIterable<Uint8Array>, maxBytes: number): Promise<ScanResult>;
}
