export const FILE_SCANNER = Symbol('FILE_SCANNER');
export const FILE_SCANNER_ENGINE = Symbol('FILE_SCANNER_ENGINE');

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
export type ScanStream = AsyncIterable<Uint8Array> & {
  destroy?: (error?: Error) => void;
};

export type ScanSource = (signal: AbortSignal) => Promise<ScanStream>;

export interface FileScanner {
  isConfigured(): boolean;
  checkConnection(): Promise<void>;
  scan(source: ScanSource, maxBytes: number): Promise<ScanResult>;
}
