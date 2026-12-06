// src/index.js — Key2Pdf 公開エントリポイント（ブラウザ・拡張機能・Deno 共通）

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

  function isValidPdfBytes(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < PDF_MAGIC.length) {
      return false;
    }
    return PDF_MAGIC.every((b, idx) => bytes[idx] === b);
  }

  class Key2Pdf {
    /**
     * .key バイト列をブラウザ内で直接レンダリングしマルチページ PDF を返す
     * @param {Uint8Array} keyBytes
     * @param {{ maxRenderWidth?: number, jpegQuality?: number, extractEmbeddedPreview?: boolean }} [options]
     * @returns {Promise<{ ok: boolean, pdfBytes?: Uint8Array, pageCount?: number, source?: string, reason?: string }>}
     */
    static async renderKeyToPdf(keyBytes, options = {}) {
      if (!(keyBytes instanceof Uint8Array) || keyBytes.length === 0) {
        return { ok: false, reason: "empty_input" };
      }

      if (options.extractEmbeddedPreview) {
        const embedded = await Key2Pdf.tryExtractEmbeddedPreview(keyBytes);
        if (embedded.ok) return embedded;
      }

      const Extractor = root.RichKeynoteExtractor;
      const Renderer = root.CanvasRenderer;
      if (!Extractor || !Renderer) {
        return { ok: false, reason: "key2pdf_modules_unavailable" };
      }

      let doc;
      try {
        doc = await Extractor.extractDocument(keyBytes);
      } catch (err) {
        return {
          ok: false,
          reason: `iwork_parse_failed:${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const rendered = await Renderer.renderDocumentToPdf(doc, {
        keyBytes,
        maxRenderWidth: options.maxRenderWidth,
        jpegQuality: options.jpegQuality,
      });
      if (!rendered.ok) return rendered;
      return {
        ...rendered,
        source: "key2pdf-renderer",
      };
    }

    /**
     * .pptx バイト列を Canvas 描画しマルチページ PDF を返す (.key と同じ描画器・PDF 生成を共用)
     * @param {Uint8Array} pptxBytes
     * @param {{ maxRenderWidth?: number, jpegQuality?: number }} [options]
     * @returns {Promise<{ ok: boolean, pdfBytes?: Uint8Array, pageCount?: number, source?: string, reason?: string }>}
     */
    static async renderPptxToPdf(pptxBytes, options = {}) {
      if (!(pptxBytes instanceof Uint8Array) || pptxBytes.length === 0) {
        return { ok: false, reason: "empty_input" };
      }
      const Extractor = root.PptxExtractor;
      const Renderer = root.CanvasRenderer;
      if (!Extractor || !Renderer) {
        return { ok: false, reason: "key2pdf_modules_unavailable" };
      }

      let doc;
      try {
        doc = await Extractor.extractDocument(pptxBytes);
      } catch (err) {
        return {
          ok: false,
          reason: `pptx_parse_failed:${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const rendered = await Renderer.renderDocumentToPdf(doc, {
        maxRenderWidth: options.maxRenderWidth,
        jpegQuality: options.jpegQuality,
      });
      if (!rendered.ok) return rendered;
      return { ...rendered, source: "key2pdf-pptx-renderer" };
    }

    /**
     * .pptx に埋め込まれた動画 (includeAudio 指定時は音声も) を無変換で取り出す
     * @param {Uint8Array} pptxBytes
     * @param {{ includeAudio?: boolean }} [options]
     * @returns {Promise<{ ok: boolean, media?: Array<{ slide: number, name: string, ext: string, kind: string, bytes: Uint8Array }>, reason?: string }>}
     */
    static async extractPptxMedia(pptxBytes, options = {}) {
      if (!(pptxBytes instanceof Uint8Array) || pptxBytes.length === 0) {
        return { ok: false, reason: "empty_input" };
      }
      const Extractor = root.PptxExtractor;
      if (!Extractor) return { ok: false, reason: "key2pdf_modules_unavailable" };
      try {
        return { ok: true, media: await Extractor.extractMedia(pptxBytes, options) };
      } catch (err) {
        return {
          ok: false,
          reason: `pptx_parse_failed:${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    /**
     * .key 内の同梱 QuickLook/Preview.pdf を抽出する（存在しない場合は ok: false）
     * @param {Uint8Array} keyBytes
     * @returns {Promise<{ ok: boolean, pdfBytes?: Uint8Array, source?: string, reason?: string }>}
     */
    static async tryExtractEmbeddedPreview(keyBytes) {
      const ZipReaderClass = root.ZipReader || globalThis.ManabaExt?.ZipReader;
      if (!ZipReaderClass) {
        return { ok: false, reason: "zip_reader_unavailable" };
      }
      let reader;
      try {
        reader = new ZipReaderClass(keyBytes);
      } catch {
        return { ok: false, reason: "invalid_key_archive" };
      }

      for (const cand of ["QuickLook/Preview.pdf", "Preview.pdf"]) {
        const bytes = await reader.readEntry(cand);
        if (isValidPdfBytes(bytes)) {
          return { ok: true, pdfBytes: bytes, source: "embedded-preview" };
        }
      }
      const suffix = reader.listEntries().find((e) => /(?:^|\/)preview\.pdf$/i.test(e.name));
      if (suffix) {
        const bytes = await reader.extractEntry(suffix);
        if (isValidPdfBytes(bytes)) {
          return { ok: true, pdfBytes: bytes, source: "embedded-preview" };
        }
      }
      return { ok: false, reason: "embedded_preview_not_found" };
    }
  }

  root.Key2Pdf = Key2Pdf;
  root.convert = Key2Pdf.renderKeyToPdf;
  globalThis.Key2PdfEngine = Key2Pdf;
})();
