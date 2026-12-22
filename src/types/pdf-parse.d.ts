declare module 'pdf-parse' {
  interface PdfParseOptions {
    max?: number;
    version?: string;
    pagerender?: (pageData: unknown) => Promise<string> | string;
  }
  interface PdfParseResult {
    numpages: number;
    numrender?: number;
    info?: Record<string, unknown>;
    metadata?: unknown;
    text: string;
    version?: string;
  }
  function pdfParse(data: Buffer | Uint8Array, options?: PdfParseOptions): Promise<PdfParseResult>;
  export = pdfParse;
}
