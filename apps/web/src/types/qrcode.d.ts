// Minimal typings for the parts of `qrcode` we use. The package ships without
// types and `@types/qrcode` is not installed; this keeps the import typed
// without adding a dependency (the package itself is already a dev-time app
// dependency, and its browser entry is what Vite resolves).
declare module "qrcode" {
  export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

  export interface QrRenderOptions {
    /** High = 30% of the code may be covered (our centre logo). */
    errorCorrectionLevel?: QrErrorCorrectionLevel;
    /** Quiet zone in modules. The card supplies its own padding, so 0. */
    margin?: number;
    /** Output width in pixels (square). */
    width?: number;
    color?: {
      /** Hex with a leading #, e.g. "#18181b". */
      dark?: string;
      light?: string;
    };
  }

  export function toDataURL(text: string, options?: QrRenderOptions): Promise<string>;
  export function toString(text: string, options?: QrRenderOptions & { type?: "svg" | "utf8" }): Promise<string>;
  export function toCanvas(canvas: HTMLCanvasElement, text: string, options?: QrRenderOptions): Promise<HTMLCanvasElement>;

  const QRCode: {
    toDataURL: typeof toDataURL;
    toString: typeof toString;
    toCanvas: typeof toCanvas;
  };

  export default QRCode;
}
