import assert from "node:assert/strict";
import "../src/zip_reader.js";
import "../src/pdf_builder.js";
import "../src/rich_keynote_extractor.js";
import "../src/canvas_renderer.js";
import "../src/index.js";

const { Key2Pdf, RichKeynoteExtractor, CanvasRenderer } = globalThis.Key2Pdf;

function createSpyCanvasClass() {
  const ops = [];
  class SpyCanvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      const ctx = {
        fillStyle: "#000000",
        strokeStyle: "#000000",
        lineWidth: 1,
        font: "16px sans-serif",
        textAlign: "left",
        textBaseline: "top",
        globalAlpha: 1,
        save() {},
        restore() {},
        scale() {},
        translate() {},
        rotate(rad) {
          ops.push({ type: "rotate", rad });
        },
        setLineDash() {},
        beginPath() {},
        closePath() {},
        moveTo(x, y) {
          ops.push({ type: "moveTo", x, y });
        },
        lineTo(x, y) {
          ops.push({ type: "lineTo", x, y });
        },
        rect(x, y, w, h) {
          ops.push({ type: "rect", x, y, w, h });
        },
        clip() {},
        fill() {
          ops.push({ type: "fill", fillStyle: ctx.fillStyle });
        },
        stroke() {
          ops.push({ type: "stroke", strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth });
        },
        fillRect(x, y, w, h) {
          ops.push({ type: "fillRect", x, y, w, h, fillStyle: ctx.fillStyle });
        },
        strokeRect(x, y, w, h) {
          ops.push({ type: "strokeRect", x, y, w, h, strokeStyle: ctx.strokeStyle });
        },
        drawImage() {},
        fillText(text, x, y) {
          ops.push({
            type: "fillText",
            text,
            x,
            y,
            textBaseline: ctx.textBaseline,
            fillStyle: ctx.fillStyle,
            font: ctx.font,
          });
        },
        measureText(text) {
          const fsMatch = String(ctx.font || "").match(/(\d+(?:\.\d+)?)px/);
          const fs = fsMatch ? Number(fsMatch[1]) : 16;
          // ブラウザ同様 textBaseline==="top" のときは fontBoundingBoxAscent が小さい値を返す挙動を再現
          const isTop = ctx.textBaseline === "top";
          return {
            width: String(text).length * 10,
            fontBoundingBoxAscent: isTop ? 2 : fs * 0.85,
            fontBoundingBoxDescent: isTop ? fs : fs * 0.15,
          };
        },
      };
      return ctx;
    }

    convertToBlob() {
      const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
      return Promise.resolve(new Blob([fakeJpeg], { type: "image/jpeg" }));
    }
  }
  return { SpyCanvas, ops };
}

Deno.test("RichKeynoteExtractor: GroupArchive・ConnectionLine・文字ラン・透過枠・スライド番号を抽出する", async () => {
  const originalParser = globalThis.ManabaExtIworkParser;

  const objects = new Map([
    ["doc", {
      messages: [{
        info: { type: 2 },
        data: {
          size: { width: 1920, height: 1080 },
          slideTree: { slides: [{ identifier: "n1" }] },
        },
      }],
    }],
    ["n1", { messages: [{ info: { type: 4 }, data: { slide: { identifier: "s1" } } }] }],
    ["s1", {
      messages: [{
        info: { type: 5 },
        data: {
          drawablesZOrder: [
            { identifier: "ph1" },
            { identifier: "grp1" },
            { identifier: "boxFrom" },
            { identifier: "boxTo" },
            { identifier: "conn1" },
            { identifier: "hlText" },
          ],
        },
      }],
    }],
    // スライド番号プレースホルダ (type 7)
    ["ph1", {
      messages: [{
        info: { type: 7 },
        data: {
          super: {
            geometry: { position: { x: 1880, y: 50 }, size: { width: 0, height: 0 }, angle: 0 },
          },
          ownedStorage: { identifier: "stPh" },
        },
      }],
    }],
    ["stPh", { messages: [{ info: { type: 2001 }, data: { text: ["\uFFFC"] } }] }],
    // グループ図形 (type 3008)
    ["grp1", {
      messages: [{
        info: { type: 3008 },
        data: {
          super: {
            geometry: { position: { x: 400, y: 200 }, size: { width: 300, height: 80 }, angle: 0 },
          },
          children: [{ identifier: "grpChild" }],
        },
      }],
    }],
    ["grpChild", {
      messages: [{
        info: { type: 2011 },
        data: {
          super: {
            super: {
              geometry: { position: { x: 20, y: 10 }, size: { width: 100, height: 0 }, angle: 0 },
              style: { identifier: "arrowStyle" },
            },
          },
          ownedStorage: { identifier: "stEmpty" },
          isTextBox: false,
        },
      }],
    }],
    ["stEmpty", { messages: [{ info: { type: 2001 }, data: { text: [] } }] }],
    ["arrowStyle", {
      messages: [{
        info: { type: 2025 },
        data: {
          super: {
            shapeProperties: {
              fill: {},
              stroke: { color: { r: 1, g: 0, b: 0, a: 1 }, width: 6, pattern: { type: 1 } },
              headLineEnd: {
                identifier: "simple arrow",
                isFilled: true,
                path: { elements: [{ type: 1 }] },
              },
            },
          },
        },
      }],
    }],
    // 接続元・接続先ボックス（黒塗りの親スタイルを fill: {} で透過上書き）
    ["boxParentStyle", {
      messages: [{
        info: { type: 2025 },
        data: { super: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } } },
      }],
    }],
    ["boxRedOutlineStyle", {
      messages: [{
        info: { type: 2025 },
        data: {
          super: {
            super: { parent: { identifier: "boxParentStyle" } },
            shapeProperties: {
              fill: {},
              stroke: { color: { r: 0.8, g: 0.1, b: 0.1, a: 1 }, width: 5, pattern: { type: 1 } },
            },
          },
        },
      }],
    }],
    ["boxFrom", {
      messages: [{
        info: { type: 2011 },
        data: {
          super: {
            super: {
              geometry: {
                position: { x: 100, y: 300 },
                size: { width: 180, height: 60 },
                angle: 0,
              },
              style: { identifier: "boxRedOutlineStyle" },
            },
          },
          isTextBox: false,
        },
      }],
    }],
    ["boxTo", {
      messages: [{
        info: { type: 2011 },
        data: {
          super: {
            super: {
              geometry: {
                position: { x: 500, y: 300 },
                size: { width: 180, height: 60 },
                angle: 0,
              },
              style: { identifier: "boxRedOutlineStyle" },
            },
          },
          isTextBox: false,
        },
      }],
    }],
    // 接続線 (type 3009 — Keynote 実データ同様 data.super.pathsource に配置)
    ["conn1", {
      messages: [{
        info: { type: 3009 },
        data: {
          super: {
            super: {
              geometry: {
                position: { x: 190, y: 330 },
                size: { width: 400, height: 40 },
                angle: 0,
              },
              style: { identifier: "arrowStyle" },
            },
            pathsource: {
              connectionLinePathSource: {
                super: {
                  naturalSize: { width: 400, height: 40 },
                  path: {
                    elements: [
                      { type: 1, points: [{ x: 0, y: 0 }] },
                      { type: 2, points: [{ x: 200, y: 60 }] },
                      { type: 2, points: [{ x: 400, y: 0 }] },
                    ],
                  },
                },
              },
            },
          },
          connectedFrom: { identifier: "boxFrom" },
          connectedTo: { identifier: "boxTo" },
        },
      }],
    }],
    // 文字単位装飾付きテキスト (object なしリセット境界で修飾が解除されることも確認)
    ["hlText", {
      messages: [{
        info: { type: 2011 },
        data: {
          super: {
            super: {
              geometry: { position: { x: 60, y: 500 }, size: { width: 0, height: 0 }, angle: 0 },
            },
            pathsource: { bezierPathSource: { naturalSize: { width: 400, height: 50 } } },
          },
          ownedStorage: { identifier: "stRich" },
          isTextBox: true,
        },
      }],
    }],
    ["stRich", {
      messages: [{
        info: { type: 2001 },
        data: {
          text: ["A旧B新通常"],
          tableCharStyle: {
            entries: [
              { characterIndex: 0, object: { identifier: "csNorm" } },
              { characterIndex: 1, object: { identifier: "csStrike" } },
              { characterIndex: 2, object: { identifier: "csBg" } },
              { characterIndex: 4 },
            ],
          },
        },
      }],
    }],
    ["csNorm", {
      messages: [{
        info: { type: 2021 },
        data: { charProperties: { fontSize: 32, fontColor: { r: 0, g: 0, b: 0, a: 1 } } },
      }],
    }],
    ["csStrike", {
      messages: [{
        info: { type: 2021 },
        data: {
          charProperties: {
            fontSize: 32,
            strikethru: 1,
            fontColor: { r: 0.4, g: 0.4, b: 0.4, a: 1 },
          },
        },
      }],
    }],
    ["csBg", {
      messages: [{
        info: { type: 2021 },
        data: {
          charProperties: {
            fontSize: 32,
            backgroundColor: { r: 0.9, g: 0.95, b: 0.9, a: 1 },
            fontColor: { r: 0.1, g: 0.3, b: 0.8, a: 1 },
          },
        },
      }],
    }],
  ]);

  globalThis.ManabaExtIworkParser = {
    __decodeRaw() {
      return Promise.resolve({
        zip: { files: {} },
        limits: {},
        objects,
        decodedMessages: objects.size,
        skippedFrames: 0,
        helpers: {
          findDataFile: () => undefined,
          readZipBytes: () => Promise.resolve(new Uint8Array()),
          detectMime: () => "image/png",
          parseChart: () => undefined,
          parseTableRows: () => [],
        },
      });
    },
  };

  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc = await RichKeynoteExtractor.extractDocument(new Uint8Array([1, 2, 3]));
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    // ページ番号 "1"
    const phText = items.find((i) => i.kind === "text" && i.plainText === "1");
    assert.ok(phText);

    // グループ子要素座標 (400+20, 200+10) = (420, 210)
    const grpArrow = items.find((i) => i.id === "grpChild");
    assert.equal(grpArrow.x, 420);
    assert.equal(grpArrow.y, 210);
    assert.equal(grpArrow.shapeStyle.strokeWidth, 6);

    // fill: {} により親の黒塗りが透過上書きされている
    const boxFromShape = items.find((i) => i.id === "boxFrom");
    assert.equal(boxFromShape.shapeStyle.fillColor, null);
    assert.equal(boxFromShape.shapeStyle.strokeWidth, 5);

    // 接続線
    const conn = items.find((i) => i.id === "conn1");
    assert.ok(conn?.fromBounds);
    assert.ok(conn?.toBounds);

    // ラン単位装飾 (object なしリセット境界で修飾が解除される)
    const hlItem = items.find((i) => i.id === "text-hlText");
    assert.equal(hlItem.width, 400);
    assert.equal(hlItem.hasExplicitBox, false);
    assert.equal(hlItem.paragraphs[0].runs.length, 4);
    assert.equal(hlItem.paragraphs[0].runs[1].strikethru, true);
    assert.equal(hlItem.paragraphs[0].runs[2].backgroundColor, "rgba(230, 242, 230, 1)");
    assert.equal(hlItem.paragraphs[0].runs[3].text, "通常");
    assert.equal(hlItem.paragraphs[0].runs[3].backgroundColor, null);
    assert.equal(hlItem.paragraphs[0].runs[3].strikethru, false);

    // Canvas 描画 + PDF 化 + 透明テキスト層検証
    const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.equal(ops.some((o) => o.type === "fillText" && o.text === "1"), true);
    assert.equal(
      ops.some((o) => o.type === "fillRect" && o.fillStyle === "rgba(230, 242, 230, 1)"),
      true,
    );
    const pdfLatin1 = new TextDecoder("latin1").decode(pdfRes.pdfBytes);
    assert.equal(pdfLatin1.includes("\n3 Tr\n"), true);
    assert.equal(pdfLatin1.includes("/ToUnicode"), true);
    assert.equal(pdfLatin1.includes("/CIDToGIDMap"), true);
    assert.equal(pdfLatin1.includes("<901A>"), true); // "通" (U+901A)
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: 明示ボックス中央配置と移動済み接続線カーブ再計算", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc = {
      scenes: [{
        width: 1920,
        height: 1080,
        items: [
          {
            id: "box-1",
            kind: "shape",
            zIndex: 0,
            x: 100,
            y: 240,
            width: 220,
            height: 100,
            shapeStyle: { strokeWidth: 3, strokeColor: "rgba(0,0,0,1)", fillColor: null },
          },
          {
            id: "text-box-1",
            kind: "text",
            zIndex: 1,
            x: 100,
            y: 240,
            resolvedX: 100,
            resolvedY: 240,
            width: 220,
            height: 100,
            geomWidth: 220,
            geomHeight: 100,
            hasExplicitBox: true,
            naturalWidth: 220,
            naturalHeight: 100,
            align: "center",
            verticalAlign: "middle",
            padding: { top: 4, right: 4, bottom: 4, left: 4 },
            paragraphs: [{
              align: "center",
              lineHeight: 1.2,
              runs: [{ text: "一覧", fontSize: 32, color: "rgba(0,0,0,1)" }],
            }],
          },
          {
            id: "conn-moved",
            kind: "connection",
            zIndex: 2,
            x: 180,
            y: 340,
            width: 400,
            height: 500,
            fromBounds: { x: 820, y: 890, width: 220, height: 100 },
            toBounds: { x: 100, y: 240, width: 220, height: 100 },
            pathInfo: {
              elements: [
                { type: 1, points: [{ x: 520, y: 600 }] }, // 旧 fromCenter=(700,940) -> 移動後は (930,940)
                { type: 2, points: [{ x: 60, y: 360 }] },
                { type: 2, points: [{ x: 30, y: -50 }] },
              ],
            },
            shapeStyle: {
              strokeWidth: 4,
              strokeColor: "rgba(0,0,0,1)",
              headLineEnd: { identifier: "arrow", isFilled: true },
            },
          },
        ],
      }],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const textOp = ops.find((o) => o.type === "fillText" && o.text === "一覧");
    assert.ok(textOp);
    assert.equal(textOp.textBaseline, "alphabetic");
    // 明示ボックス (y=240, h=100) 内の中央付近にベースラインが配置され、PDF 側 Tm Y と完全一致する
    assert.equal(textOp.y > 280 && textOp.y < 325, true);
    const pdfLatin1 = new TextDecoder("latin1").decode(res.pdfBytes);
    const expectedPdfY = Number((540 - textOp.y * 0.5).toFixed(2).replace(/\.00$/, ""));
    assert.equal(pdfLatin1.includes(` ${expectedPdfY} Tm\n`), true);

    // 移動後の接続元ボックス左端 (x=820) 付近から線が始まっている
    const moveOp = ops.find((o) => o.type === "moveTo");
    assert.ok(moveOp);
    assert.equal(moveOp.x > 780 && moveOp.x <= 822, true);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("CanvasRenderer: 明朝・太字ゴシック・欧文フォントの汎用解決とベースライン一致", async () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const doc = {
      scenes: [{
        width: 1920,
        height: 1080,
        items: [{
          id: "text-fonts",
          kind: "text",
          zIndex: 0,
          x: 100,
          y: 200,
          width: 800,
          height: 200,
          geomWidth: 800,
          geomHeight: 0,
          align: "left",
          verticalAlign: "top",
          padding: { top: 4, right: 4, bottom: 4, left: 4 },
          paragraphs: [
            {
              align: "left",
              lineHeight: 1.2,
              runs: [{ text: "明朝見出し", fontSize: 40, fontName: "HiraMinProN-W3" }],
            },
            {
              align: "left",
              lineHeight: 1.2,
              runs: [{ text: "太字ゴシック", fontSize: 40, fontName: "HiraKakuProN-W6" }],
            },
            {
              align: "left",
              lineHeight: 1.2,
              runs: [{ text: "Helvetica Body", fontSize: 32, fontName: "HelveticaNeue-Light" }],
            },
          ],
        }],
      }],
    };

    const res = await CanvasRenderer.renderDocumentToPdf(doc);
    assert.equal(res.ok, true);

    const minchoOp = ops.find((o) => o.type === "fillText" && o.text === "明朝見出し");
    const boldOp = ops.find((o) => o.type === "fillText" && o.text === "太字ゴシック");
    const helvOp = ops.find((o) => o.type === "fillText" && o.text === "Helvetica Body");
    assert.ok(minchoOp?.font.includes("Hiragino Mincho ProN") && minchoOp.font.includes("serif"));
    assert.ok(boldOp?.font.startsWith("700 ") && boldOp.font.includes("Hiragino Kaku Gothic ProN"));
    assert.ok(helvOp?.font.startsWith("300 ") && helvOp.font.includes("Helvetica Neue"));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Key2Pdf.renderKeyToPdf: 空入力時は empty_input を返す", async () => {
  const res = await Key2Pdf.renderKeyToPdf(new Uint8Array(0));
  assert.equal(res.ok, false);
  assert.equal(res.reason, "empty_input");
});
