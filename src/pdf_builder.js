// shared/pdf_builder.js — 外部依存ゼロのマルチページ JPEG -> PDF 1.4 バイナリビルダー

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * 複数ページの JPEG 画像を標準 PDF 1.4 ドキュメントに組み立てるクラス
   */
  class PdfBuilder {
    /**
     * @param {Array<{
     *   jpegBytes: Uint8Array,
     *   pixelWidth: number,
     *   pixelHeight: number,
     *   pageWidthPt?: number,
     *   pageHeightPt?: number
     * }>} pages
     * @returns {Uint8Array}
     */
    static buildFromJpegPages(pages) {
      if (!Array.isArray(pages) || pages.length === 0) {
        throw new Error("PdfBuilder requires at least one page");
      }

      const encoder = new TextEncoder();
      const chunks = [];
      const offsets = [];
      let totalLength = 0;

      const pushBytes = (bytes) => {
        chunks.push(bytes);
        totalLength += bytes.length;
      };
      const pushAscii = (text) => {
        pushBytes(encoder.encode(text));
      };
      const startObj = (objId) => {
        offsets[objId] = totalLength;
        pushAscii(`${objId} 0 obj\n`);
      };

      pushAscii("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

      // 1: Catalog, 2: Pages
      const pageObjIds = [];
      const objectsPerPage = 3; // Page + Content + Image
      for (let i = 0; i < pages.length; i++) {
        pageObjIds.push(3 + i * objectsPerPage);
      }

      startObj(1);
      pushAscii("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

      startObj(2);
      const kids = pageObjIds.map((id) => `${id} 0 R`).join(" ");
      pushAscii(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        const pageId = pageObjIds[i];
        const contentId = pageId + 1;
        const imageId = pageId + 2;

        const wPt = PdfBuilder.#formatNum(page.pageWidthPt || page.pixelWidth * 0.5);
        const hPt = PdfBuilder.#formatNum(page.pageHeightPt || page.pixelHeight * 0.5);

        startObj(pageId);
        pushAscii(
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] ` +
            `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> ` +
            `/Contents ${contentId} 0 R >>\nendobj\n`,
        );

        const contentStream = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ\n`;
        startObj(contentId);
        pushAscii(
          `<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`,
        );

        startObj(imageId);
        pushAscii(
          `<< /Type /XObject /Subtype /Image /Width ${Math.round(page.pixelWidth)} ` +
            `/Height ${Math.round(page.pixelHeight)} /ColorSpace /DeviceRGB ` +
            `/BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`,
        );
        pushBytes(page.jpegBytes);
        pushAscii("\nendstream\nendobj\n");
      }

      const xrefOffset = totalLength;
      const objCount = 2 + pages.length * objectsPerPage + 1;
      pushAscii(`xref\n0 ${objCount}\n`);
      pushAscii("0000000000 65535 f \n");
      for (let id = 1; id < objCount; id++) {
        const off = String(offsets[id] || 0).padStart(10, "0");
        pushAscii(`${off} 00000 n \n`);
      }
      pushAscii(
        `trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      );

      const output = new Uint8Array(totalLength);
      let cursor = 0;
      for (const chunk of chunks) {
        output.set(chunk, cursor);
        cursor += chunk.length;
      }
      return output;
    }

    static #formatNum(n) {
      return Number(n).toFixed(2).replace(/\.00$/, "");
    }
  }

  root.PdfBuilder = PdfBuilder;
  if (globalThis.Key2Pdf) {
    globalThis.Key2Pdf.PdfBuilder = PdfBuilder;
  } else {
    globalThis.Key2Pdf = { PdfBuilder };
  }
})();
