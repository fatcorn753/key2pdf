// tests/iwa_totality_test.js — 実 .iwa/.key バイナリ合成による仕様全域・不変条件・境界・PDF 自己検証テストスイート

import assert from "node:assert/strict";
import "../src/zip_reader.js";
import "../src/pdf_builder.js";
import "../src/rich_keynote_extractor.js";
import "../src/canvas_renderer.js";
import "../src/index.js";

import {
  buildIwaBytes,
  buildKeyContainer,
  buildSnappyFramedIwa,
  concatBytes,
  createSpyCanvasClass,
  encodeChartDrawableBinary,
  encodeTstTileRowCells,
  encodeVarint,
  loadRealIworkRuntime,
  makeMinimalPngBytes,
  verifyPdfStructure,
} from "./iwa_test_harness.js";
import {
  IGNORED_METADATA_TYPES,
  isCommandOrSelectionTypeName,
  SUPPORTED_ARCHIVE_TYPES,
  UNSUPPORTED_VISUAL_TYPES,
} from "./iwa_totality_manifest.js";

const { Key2Pdf, RichKeynoteExtractor, CanvasRenderer, ZipReader } = globalThis.Key2Pdf;

const ref = (id) => ({ identifier: BigInt(id) });

function makePrng(seed = 0x51a70001) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

Deno.test("Totality Manifest: KeynoteArchives (629型) の全非コマンド型と完全全単射を成す", async () => {
  const rt = await loadRealIworkRuntime();
  const registered = Object.entries(rt.KeynoteArchives).map(([k, v]) => ({
    id: Number(k),
    typeName: String(v.typeName || ""),
  }));
  assert.equal(registered.length, 629);

  for (const id of SUPPORTED_ARCHIVE_TYPES) {
    assert.equal(IGNORED_METADATA_TYPES.has(id), false, `duplicate in IGNORED: ${id}`);
    assert.equal(UNSUPPORTED_VISUAL_TYPES.has(id), false, `duplicate in UNSUPPORTED: ${id}`);
  }
  for (const id of IGNORED_METADATA_TYPES) {
    assert.equal(UNSUPPORTED_VISUAL_TYPES.has(id), false, `duplicate in UNSUPPORTED: ${id}`);
  }

  const uncategorized = [];
  for (const { id, typeName } of registered) {
    const shortName = typeName.split(".").pop() || typeName;
    const inManifest = SUPPORTED_ARCHIVE_TYPES.has(id) ||
      IGNORED_METADATA_TYPES.has(id) ||
      UNSUPPORTED_VISUAL_TYPES.has(id);
    if (!inManifest && !isCommandOrSelectionTypeName(shortName)) {
      uncategorized.push(`${id}:${typeName}`);
    }
  }
  assert.deepEqual(uncategorized, []);

  const validIdSet = new Set(registered.map((r) => r.id));
  for (
    const id of [...SUPPORTED_ARCHIVE_TYPES, ...IGNORED_METADATA_TYPES, ...UNSUPPORTED_VISUAL_TYPES]
  ) {
    assert.equal(validIdSet.has(id), true, `manifest references unknown archive type ${id}`);
  }
});

Deno.test("Wire E2E (Single-file .key): 実 Snappy+Protobuf デコードから図形・グループ・接続線・装飾テキスト・PDF まで一気通貫で処理する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [{
          type: 2,
          data: {
            size: { width: 1920, height: 1080 },
            slideTree: { slides: [ref(2), ref(3)] },
          },
        }],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      { id: 3, messages: [{ type: 4, data: { slide: ref(11), isHidden: true } }] },
      { id: 11, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
      {
        id: 9,
        messages: [{
          type: 9,
          data: { slideProperties: { fill: { color: { r: 0.95, g: 0.97, b: 1, a: 1 } } } },
        }],
      },
      {
        id: 10,
        messages: [{
          type: 5,
          data: {
            style: ref(9),
            drawablesZOrder: [ref(20), ref(21), ref(22), ref(23), ref(24), ref(25)],
          },
        }],
      },
      {
        id: 20,
        messages: [{
          type: 7,
          data: {
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1840, y: 1000 }, size: { width: 60, height: 40 } },
                },
              },
              ownedStorage: ref(120),
            },
          },
        }],
      },
      { id: 120, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
      {
        id: 21,
        messages: [{
          type: 3008,
          data: {
            super: {
              geometry: {
                position: { x: 100, y: 100 },
                size: { width: 200, height: 100 },
                angle: 90,
              },
            },
            children: [ref(210)],
          },
        }],
      },
      {
        id: 210,
        messages: [{
          type: 3004,
          data: {
            super: {
              geometry: { position: { x: 0, y: 0 }, size: { width: 40, height: 20 }, angle: 0 },
            },
            style: ref(301),
            pathsource: {
              scalarPathSource: { type: 0, scalar: 10, naturalSize: { width: 40, height: 20 } },
            },
          },
        }],
      },
      {
        id: 22,
        messages: [{
          type: 2011,
          data: {
            super: {
              super: {
                geometry: { position: { x: 100, y: 300 }, size: { width: 160, height: 80 } },
              },
              style: ref(301),
            },
            isTextBox: false,
          },
        }],
      },
      {
        id: 23,
        messages: [{
          type: 2011,
          data: {
            super: {
              super: {
                geometry: { position: { x: 500, y: 300 }, size: { width: 160, height: 80 } },
              },
              style: ref(301),
            },
            isTextBox: false,
          },
        }],
      },
      {
        id: 24,
        messages: [{
          type: 3009,
          data: {
            super: {
              super: {
                geometry: { position: { x: 180, y: 340 }, size: { width: 400, height: 40 } },
              },
              style: ref(302),
              pathsource: {
                connectionLinePathSource: {
                  super: {
                    naturalSize: { width: 400, height: 40 },
                    path: {
                      elements: [
                        { type: 1, points: [{ x: 0, y: 0 }] },
                        { type: 2, points: [{ x: 200, y: 50 }] },
                        { type: 2, points: [{ x: 400, y: 0 }] },
                      ],
                    },
                  },
                },
              },
            },
            connectedFrom: ref(22),
            connectedTo: ref(23),
          },
        }],
      },
      {
        id: 25,
        messages: [{
          type: 2011,
          data: {
            super: {
              super: {
                geometry: { position: { x: 80, y: 500 }, size: { width: 700, height: 260 } },
              },
              style: ref(303),
              pathsource: { bezierPathSource: { naturalSize: { width: 700, height: 260 } } },
            },
            ownedStorage: ref(125),
            isTextBox: true,
          },
        }],
      },
      {
        id: 125,
        messages: [{
          type: 2001,
          data: {
            text: ["先頭強調\n通常行🚀\n"],
            tableParaStyle: { entries: [{ characterIndex: 0, object: ref(401) }] },
            tableCharStyle: {
              entries: [
                { characterIndex: 0, object: ref(402) },
                { characterIndex: 2 },
              ],
            },
            tableLayoutStyle: { entries: [{ characterIndex: 0, object: ref(403) }] },
            tableListStyle: { entries: [{ characterIndex: 0, object: ref(404) }] },
            tableParaData: { entries: [{ characterIndex: 0, first: 0 }] },
          },
        }],
      },
      {
        id: 300,
        messages: [{
          type: 3015,
          data: { shapeProperties: { fill: { color: { r: 0, g: 0, b: 0, a: 1 } } } },
        }],
      },
      {
        id: 301,
        messages: [{
          type: 2025,
          data: {
            super: {
              super: { parent: ref(300) },
              shapeProperties: {
                fill: {},
                stroke: { color: { r: 0.1, g: 0.3, b: 0.8, a: 1 }, width: 4, pattern: { type: 1 } },
              },
            },
          },
        }],
      },
      {
        id: 302,
        messages: [{
          type: 2025,
          data: {
            super: {
              shapeProperties: {
                stroke: {
                  color: { r: 0.9, g: 0.1, b: 0.1, a: 1 },
                  width: 5,
                  pattern: { type: 0, pattern: [10, 6] },
                },
                headLineEnd: {
                  identifier: "arrow",
                  isFilled: true,
                  path: { elements: [{ type: 1, points: [{ x: 0, y: 0 }] }] },
                },
              },
            },
          },
        }],
      },
      {
        id: 303,
        messages: [{
          type: 2025,
          data: { shapeProperties: { paddingNull: true, verticalAlignment: 1 } },
        }],
      },
      {
        id: 401,
        messages: [{
          type: 2022,
          data: {
            paraProperties: {
              alignment: 0,
              lineSpacing: { mode: 0, amount: 1.1 },
              spaceAfter: 8,
            },
            charProperties: { fontSize: 30, fontName: "HiraKakuProN-W3" },
          },
        }],
      },
      {
        id: 402,
        messages: [{
          type: 2021,
          data: {
            charProperties: {
              bold: true,
              underline: 1,
              strikethru: 1,
              backgroundColor: { r: 1, g: 0.9, b: 0.4, a: 1 },
              fontColor: { r: 0.8, g: 0, b: 0, a: 1 },
            },
          },
        }],
      },
      {
        id: 403,
        messages: [{
          type: 2024,
          data: {
            columnProperties: {
              verticalAlignment: 1,
              padding: { top: 10, right: 12, bottom: 10, left: 12 },
            },
          },
        }],
      },
      {
        id: 404,
        messages: [{
          type: 2023,
          data: { labelTypes: [3], numberTypes: [0], indents: [24], textIndents: [24] },
        }],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 1);
    assert.equal(pdfRes.source, "key2pdf-renderer");

    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.pageCount, 1);
    assert.equal(verified.hasTextLayer, true);
    assert.ok(verified.toUnicodeCount >= 6);

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;
    const rotChild = items.find((i) => i.id === "210");
    assert.equal(rotChild.angle, 90);
    assert.equal(rotChild.shapeStyle.fillColor, null);
    assert.equal(rotChild.shapeStyle.strokeWidth, 4);

    const conn = items.find((i) => i.id === "24");
    assert.ok(conn?.fromBounds && conn?.toBounds);
    assert.deepEqual(conn.shapeStyle.dashPattern, [10, 6]);

    const txt = items.find((i) => i.id === "text-25");
    assert.equal(txt.paragraphs.length, 3);
    assert.equal(txt.paragraphs[0].listMarker, "1. ");
    assert.equal(txt.paragraphs[0].runs[0].text, "先頭");
    assert.equal(txt.paragraphs[0].runs[0].strikethru, true);
    assert.equal(txt.paragraphs[0].runs[1].text, "強調");
    assert.equal(txt.paragraphs[0].runs[1].strikethru, false);
    assert.equal(txt.paragraphs[1].listMarker, "2. ");
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "1"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text.includes("🚀")));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Wire E2E (Index.zip・分割フレーム・Image/Table/Chart 実ヘルパ経路): TST/TSCH/Dataメディアを実バイナリで検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const pngBytes = makeMinimalPngBytes();
    const row0 = encodeTstTileRowCells([
      { kind: "string", stringId: 1 },
      { kind: "number", value: 42 },
    ]);
    const row1 = encodeTstTileRowCells([
      { kind: "duration", seconds: 172800 },
      { kind: "boolean", value: true },
    ]);

    const docIwa = buildIwaBytes(
      rt,
      [
        {
          id: 1,
          messages: [{
            type: 2,
            data: { size: { width: 1280, height: 720 }, slideTree: { slides: [ref(2)] } },
          }],
        },
        { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
        {
          id: 3,
          messages: [{
            type: 5,
            data: { drawablesZOrder: [ref(10), ref(20), ref(30)] },
          }],
        },
        {
          id: 10,
          messages: [{
            type: 3005,
            data: {
              super: {
                geometry: { position: { x: 40, y: 40 }, size: { width: 200, height: 150 } },
              },
              data: ref(900),
              mask: ref(11),
            },
          }],
        },
        {
          id: 11,
          messages: [{
            type: 3006,
            data: {
              super: { geometry: { position: { x: 10, y: 10 }, size: { width: 100, height: 80 } } },
            },
          }],
        },
        {
          id: 20,
          messages: [{
            type: 5021,
            binary: encodeChartDrawableBinary(rt, {
              chartType: 1,
              categories: ["Q1", "Q2"],
              series: [{ name: "Sales", values: [30, 75] }],
              drawableData: {
                super: {
                  geometry: { position: { x: 300, y: 60 }, size: { width: 400, height: 240 } },
                },
              },
            }),
          }],
        },
      ],
      { maxChunkBytes: 48, useBackrefs: true },
    );

    const tableIwa = buildIwaBytes(rt, [
      { id: 10, messages: [{ type: 3083, data: {} }] },
      {
        id: 30,
        messages: [{
          type: 6000,
          data: {
            super: {
              geometry: { position: { x: 80, y: 360 }, size: { width: 500, height: 160 } },
            },
            tableModel: ref(31),
          },
        }],
      },
      {
        id: 31,
        messages: [{
          type: 6001,
          data: {
            numberOfRows: 2,
            numberOfColumns: 2,
            numberOfHeaderRows: 1,
            baseDataStore: {
              stringTable: ref(32),
              tiles: { tileSize: 256, tiles: [{ tileid: 0, tile: ref(33) }] },
            },
          },
        }],
      },
      {
        id: 32,
        messages: [{
          type: 6005,
          data: {
            listType: 1,
            nextListID: 2,
            entries: [{ key: 1, refcount: 1, string: "見出しA" }],
          },
        }],
      },
      {
        id: 33,
        messages: [{
          type: 6002,
          data: {
            rowInfos: [
              {
                tileRowIndex: 0,
                cellCount: 2,
                storageVersion: 5,
                cellStorageBuffer: row0.cellStorageBuffer,
                cellOffsets: row0.cellOffsets,
              },
              {
                tileRowIndex: 1,
                cellCount: 2,
                storageVersion: 5,
                cellStorageBuffer: row1.cellStorageBuffer,
                cellOffsets: row1.cellOffsets,
              },
            ],
          },
        }],
      },
    ]);

    const keyBytes = await buildKeyContainer(rt, {
      useIndexZip: true,
      iwaFiles: { "Document.iwa": docIwa, "Tables/Table-1.iwa": tableIwa },
      extraFiles: { "Data/photo-900.png": pngBytes },
    });

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    const items = doc.scenes[0].items;

    const img = items.find((i) => i.kind === "image");
    assert.ok(img);
    assert.equal(img.mimeType, "image/png");
    assert.deepEqual(img.bytes, pngBytes);
    assert.deepEqual(img.maskRect, { x: 10, y: 10, width: 100, height: 80 });

    const chart = items.find((i) => i.kind === "chart");
    assert.ok(chart);
    assert.equal(chart.chart.type, "bar");
    assert.deepEqual(chart.chart.categories, ["Q1", "Q2"]);
    assert.deepEqual(chart.chart.series[0].values, [30, 75]);

    const tbl = items.find((i) => i.kind === "table");
    assert.ok(tbl);
    assert.deepEqual(tbl.rows, [["見出しA", "42"], ["2", "true"]]);

    const origCreateImageBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = () => Promise.resolve({ close() {} });
    try {
      const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
      assert.equal(pdfRes.ok, true);
      verifyPdfStructure(pdfRes.pdfBytes);
      assert.ok(ops.some((o) => o.type === "drawImage"));
      assert.ok(ops.some((o) => o.type === "fillText" && o.text === "見出しA"));
      assert.ok(ops.some((o) => o.type === "fillText" && o.text === "42"));
    } finally {
      globalThis.createImageBitmap = origCreateImageBitmap;
    }
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Wire Schema Reality Check: KN.SlideArchive.templateSlide と RichKeynoteExtractor のスキーマ差分を観測する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { templateSlide: ref(4), drawablesZOrder: [] } }] },
      { id: 4, messages: [{ type: 6, data: { style: ref(5), drawablesZOrder: [] } }] },
      {
        id: 5,
        messages: [{
          type: 9,
          data: { slideProperties: { fill: { color: { r: 0.2, g: 0.4, b: 0.6, a: 1 } } } },
        }],
      },
    ]);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const decoded = await rt.parser.__decodeRaw(keyBytes.buffer);
    const slideData = decoded.objects.get("3")?.messages?.[0]?.data;
    assert.equal(String(slideData?.templateSlide?.identifier), "4");
    assert.equal(slideData?.master, undefined);

    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.scenes.length, 1);
    assert.equal(doc.scenes[0].background.fillColor, null);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
  }
});

Deno.test("Totality Sweep: 非コマンド 272 アーカイブ型すべてを実バイナリ経由でデコード・抽出・PDF化しても例外が発生しない", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const allNonCmdTypes = [
      ...SUPPORTED_ARCHIVE_TYPES,
      ...IGNORED_METADATA_TYPES,
      ...UNSUPPORTED_VISUAL_TYPES,
    ];
    assert.equal(allNonCmdTypes.length, 272);

    const records = [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    ];
    const drawableRefs = [];
    let nextId = 1000;
    for (const typeId of allNonCmdTypes) {
      const objId = nextId++;
      records.push({ id: objId, messages: [{ type: typeId, data: {} }] });
      drawableRefs.push(ref(objId));
    }
    records.push({
      id: 3,
      messages: [{ type: 5, data: { drawablesZOrder: drawableRefs } }],
    });

    const iwa = buildIwaBytes(rt, records);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Totality.iwa": iwa } });
    const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
    assert.equal(doc.decodedMessages >= allNonCmdTypes.length + 3, true);
    assert.equal(doc.skippedFrames, 0);
    assert.equal(doc.scenes.length, 1);

    const res = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
    assert.equal(res.ok, true);
    verifyPdfStructure(res.pdfBytes);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Pairwise Specification Matrix: 図形種別・塗り・線・テキスト配置・lineSpacingモードの直交組み合わせを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const shapeVariants = [
      {
        pathsource: {
          scalarPathSource: { type: 0, scalar: 14, naturalSize: { width: 100, height: 60 } },
        },
        fill: { color: { r: 0.2, g: 0.6, b: 0.9, a: 1 } },
        stroke: { color: { r: 0, g: 0, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
      },
      {
        pathsource: {
          scalarPathSource: { type: 1, scalar: 6, naturalSize: { width: 100, height: 100 } },
        },
        fill: {
          gradient: {
            type: 1,
            stops: [
              { fraction: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { fraction: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
            ],
          },
        },
        stroke: { pattern: { type: 2 } },
      },
      {
        pathsource: {
          scalarPathSource: { type: 2, scalar: 20, naturalSize: { width: 120, height: 60 } },
        },
        fill: {},
        stroke: {
          color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
          width: 3,
          pattern: { type: 0, pattern: [6, 4] },
        },
      },
      {
        pathsource: {
          verticalFlip: true,
          pointPathSource: { type: 100, naturalSize: { width: 90, height: 90 } },
        },
        fill: { color: { r: 0.9, g: 0.8, b: 0.1, a: 1 } },
        stroke: undefined,
      },
      {
        pathsource: {
          horizontalFlip: true,
          pointPathSource: { type: 200, naturalSize: { width: 90, height: 90 } },
        },
        fill: { image: { technique: 0 } },
        stroke: { color: { r: 0, g: 0.5, b: 0, a: 1 }, width: 2, pattern: { type: 1 } },
      },
    ];

    const textMatrix = [
      {
        gw: 0,
        gh: 0,
        vAlign: 0,
        align: 0,
        ls: { mode: 0, amount: 0.9 },
        text: "自動幅・上\n二行目",
      },
      {
        gw: 300,
        gh: 120,
        vAlign: 1,
        align: 2,
        ls: { mode: 1, amount: 42 },
        text: "中央揃え・最小行送り",
      },
      {
        gw: 300,
        gh: 120,
        vAlign: 2,
        align: 1,
        ls: { mode: 2, amount: 34 },
        text: "右・固定行送り(abc)",
      },
      {
        gw: 300,
        gh: 0,
        vAlign: 1,
        align: 2,
        ls: { mode: 3, amount: 26 },
        text: "自動高さ・最大(A\\B)",
      },
      {
        gw: 240,
        gh: 120,
        vAlign: 0,
        align: 0,
        ls: { mode: 4, amount: 8 },
        text: "加算行送り\u2028ソフト改行",
      },
    ];

    const objects = [
      {
        id: 1,
        messages: [{
          type: 2,
          data: { size: { width: 1920, height: 1080 }, slideTree: { slides: [ref(2)] } },
        }],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
    ];
    const zOrder = [];
    let id = 100;

    for (const [idx, sv] of shapeVariants.entries()) {
      const styleId = id++;
      const shapeId = id++;
      objects.push({
        id: styleId,
        messages: [{
          type: 2025,
          data: { super: { shapeProperties: { fill: sv.fill, stroke: sv.stroke } } },
        }],
      });
      objects.push({
        id: shapeId,
        messages: [{
          type: 3004,
          data: {
            super: {
              geometry: {
                position: { x: 40 + idx * 140, y: 40 },
                size: { width: 100, height: 80 },
              },
            },
            style: ref(styleId),
            pathsource: sv.pathsource,
          },
        }],
      });
      zOrder.push(ref(shapeId));
    }

    for (const [idx, tm] of textMatrix.entries()) {
      const sStyleId = id++;
      const pStyleId = id++;
      const stId = id++;
      const boxId = id++;
      objects.push({
        id: sStyleId,
        messages: [{
          type: 2025,
          data: { shapeProperties: { verticalAlignment: tm.vAlign, paddingNull: idx % 2 === 0 } },
        }],
      });
      objects.push({
        id: pStyleId,
        messages: [{
          type: 2022,
          data: {
            paraProperties: { alignment: tm.align, lineSpacing: tm.ls },
            charProperties: { fontSize: 24, fontName: "HiraginoSans-W3" },
          },
        }],
      });
      objects.push({
        id: stId,
        messages: [{
          type: 2001,
          data: {
            text: [tm.text],
            tableParaStyle: { entries: [{ characterIndex: 0, object: ref(pStyleId) }] },
          },
        }],
      });
      objects.push({
        id: boxId,
        messages: [{
          type: 2011,
          data: {
            super: {
              super: {
                geometry: {
                  position: { x: 60 + idx * 320, y: 300 },
                  size: { width: tm.gw, height: tm.gh },
                },
              },
              style: ref(sStyleId),
              pathsource: { bezierPathSource: { naturalSize: { width: 280, height: 90 } } },
            },
            ownedStorage: ref(stId),
            isTextBox: true,
          },
        }],
      });
      zOrder.push(ref(boxId));
    }

    objects.push({ id: 3, messages: [{ type: 5, data: { drawablesZOrder: zOrder } }] });

    const iwa = buildIwaBytes(rt, objects);
    const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Document.iwa": iwa } });
    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes);
    assert.equal(pdfRes.ok, true);
    verifyPdfStructure(pdfRes.pdfBytes);
    assert.ok(ops.some((o) => o.type === "createRadialGradient"));
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === 1 && o.sy === -1));
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === -1 && o.sy === 1));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "ソフト改行"));
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Container, ZipReader & Boundary Errors: QuickLook優先抽出・破損入力・暗号化・OOXML・上限超過を検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const fakePdf = new TextEncoder().encode("%PDF-1.4\n%preview\n");
    const iwa = buildIwaBytes(rt, [
      { id: 1, messages: [{ type: 2, data: { slideTree: { slides: [ref(2)] } } }] },
      { id: 2, messages: [{ type: 4, data: { slide: ref(3) } }] },
      { id: 3, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
    ]);
    const keyWithPreview = await buildKeyContainer(rt, {
      compression: "DEFLATE",
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "QuickLook/Preview.pdf": fakePdf },
    });

    const zr = new ZipReader(keyWithPreview);
    assert.ok(zr.findEntry("quicklook/preview.pdf"));
    assert.deepEqual(await zr.readEntry("QuickLook/Preview.pdf"), fakePdf);

    const previewRes = await Key2Pdf.renderKeyToPdf(keyWithPreview, {
      extractEmbeddedPreview: true,
    });
    assert.equal(previewRes.ok, true);
    assert.equal(previewRes.source, "embedded-preview");
    assert.deepEqual(previewRes.pdfBytes, fakePdf);

    const keyInvalidPreview = await buildKeyContainer(rt, {
      compression: "STORE",
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "Preview.pdf": new TextEncoder().encode("NOT_A_PDF") },
    });
    const fallbackRes = await Key2Pdf.renderKeyToPdf(keyInvalidPreview, {
      extractEmbeddedPreview: true,
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.source, "key2pdf-renderer");

    const encryptedKey = await buildKeyContainer(rt, {
      extraFiles: { "Data/EncryptedPackage": new Uint8Array([1, 2, 3]) },
    });
    const encRes = await Key2Pdf.renderKeyToPdf(encryptedKey);
    assert.equal(encRes.ok, false);
    assert.ok(encRes.reason.includes("Encrypted"));

    const ooxmlFake = await buildKeyContainer(rt, {
      extraFiles: { "[Content_Types].xml": "<Types/>" },
    });
    const ooxmlRes = await Key2Pdf.renderKeyToPdf(ooxmlFake);
    assert.equal(ooxmlRes.ok, false);
    assert.ok(ooxmlRes.reason.includes("OOXML"));

    const iwork09 = await buildKeyContainer(rt, {
      extraFiles: { "index.apxl": "<key:presentation/>" },
    });
    const oldRes = await Key2Pdf.renderKeyToPdf(iwork09);
    assert.equal(oldRes.ok, false);
    assert.ok(oldRes.reason.includes("iwork_parse_failed"));

    const badSnappy = buildSnappyFramedIwa(new Uint8Array([1, 2, 3]), { chunkType: 0x01 });
    const badSnappyKey = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": badSnappy },
    });
    const badSnappyRes = await Key2Pdf.renderKeyToPdf(badSnappyKey);
    assert.equal(badSnappyRes.ok, false);

    const truncatedInfo = concatBytes([encodeVarint(20), new Uint8Array([0x08, 0x01])]);
    const corruptFrameKey = await buildKeyContainer(rt, {
      iwaFiles: { "Corrupt.iwa": buildSnappyFramedIwa(truncatedInfo) },
    });
    const corruptDoc = await RichKeynoteExtractor.extractDocument(corruptFrameKey);
    assert.equal(corruptDoc.skippedFrames, 1);
    assert.equal(corruptDoc.scenes.length, 0);

    assert.throws(() => new ZipReader(new Uint8Array([1, 2, 3])), /too small/);
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Property-Based Fuzzing: ランダム構造(.iwa)・循環参照・特殊文字でもクラッシュせず座標不変条件とPDF構造を満たす", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  globalThis.ManabaExtIworkParser = rt.parser;

  try {
    const rand = makePrng(0x20261204);
    const sampleStrings = [
      "日本語テスト文字列。",
      "ASCII (parens) & \\backslash",
      "Line1\nLine2\u2028Soft\n",
      "絵文字🚀混在テキスト",
      "\uFFFC埋め込み記号入り",
      "",
    ];

    for (let trial = 0; trial < 20; trial++) {
      const { SpyCanvas, ops } = createSpyCanvasClass();
      globalThis.OffscreenCanvas = SpyCanvas;

      const sceneW = rand() > 0.5 ? 1920 : 1280;
      const sceneH = sceneW === 1920 ? 1080 : 720;
      const objects = [
        {
          id: 1,
          messages: [{
            type: 2,
            data: {
              size: { width: sceneW, height: sceneH },
              slideTree: { slides: [ref(2), ref(999999)] },
            },
          }],
        },
        {
          id: 2,
          messages: [{
            type: 4,
            data: { slide: ref(3), children: [ref(2)] },
          }],
        },
      ];

      objects.push({
        id: 500,
        messages: [{ type: 2025, data: { super: { super: { parent: ref(501) } } } }],
      });
      objects.push({
        id: 501,
        messages: [{
          type: 2025,
          data: {
            super: {
              super: { parent: ref(500) },
              shapeProperties: {
                fill: { color: { r: rand(), g: rand(), b: rand(), a: 1 } },
              },
            },
          },
        }],
      });
      objects.push({
        id: 600,
        messages: [{
          type: 3008,
          data: {
            super: {
              geometry: {
                position: { x: Math.round(rand() * 200), y: Math.round(rand() * 200) },
                size: { width: 100, height: 100 },
                angle: Math.round(rand() * 360),
              },
            },
            children: [ref(601)],
          },
        }],
      });

      const zOrder = [];
      let nextId = 700;
      const itemCount = 3 + Math.floor(rand() * 5);
      for (let i = 0; i < itemCount; i++) {
        const boxId = nextId++;
        const stId = nextId++;
        const psId = nextId++;
        const text = sampleStrings[Math.floor(rand() * sampleStrings.length)];
        const gw = rand() > 0.5 ? 0 : 120 + Math.round(rand() * 400);
        const gh = rand() > 0.5 ? 0 : 40 + Math.round(rand() * 160);
        const lsMode = Math.floor(rand() * 5);
        const lsAmt = lsMode === 0 ? 0.2 + rand() * 1.5 : 15 + rand() * 30;

        objects.push({
          id: psId,
          messages: [{
            type: 2022,
            data: {
              paraProperties: {
                alignment: Math.floor(rand() * 4),
                lineSpacing: { mode: lsMode, amount: lsAmt },
              },
              charProperties: {
                fontSize: 12 + Math.round(rand() * 36),
                fontColor: { r: rand(), g: rand(), b: rand(), a: 1 },
              },
            },
          }],
        });
        objects.push({
          id: stId,
          messages: [{
            type: 2001,
            data: {
              text: [text],
              tableParaStyle: { entries: [{ characterIndex: 0, object: ref(psId) }] },
            },
          }],
        });
        objects.push({
          id: boxId,
          messages: [{
            type: 2011,
            data: {
              super: {
                super: {
                  geometry: {
                    position: {
                      x: Math.round(rand() * (sceneW - 200)),
                      y: Math.round(rand() * (sceneH - 200)),
                    },
                    size: { width: gw, height: gh },
                    angle: rand() > 0.7 ? Math.round(rand() * 45) : 0,
                  },
                },
                style: ref(501),
                pathsource: { bezierPathSource: { naturalSize: { width: 220, height: 60 } } },
              },
              ownedStorage: ref(stId),
              isTextBox: true,
            },
          }],
        });
        zOrder.push(ref(boxId));
      }
      zOrder.push(ref(999998));

      objects.push({
        id: 3,
        messages: [{ type: 5, data: { drawablesZOrder: zOrder } }],
      });

      const iwa = buildIwaBytes(rt, objects);
      const keyBytes = await buildKeyContainer(rt, { iwaFiles: { "Fuzz.iwa": iwa } });
      const doc = await RichKeynoteExtractor.extractDocument(keyBytes);
      assert.equal(doc.scenes.length, 1);

      for (const item of doc.scenes[0].items) {
        assert.equal(Number.isFinite(item.x), true, `trial ${trial}: non-finite x`);
        assert.equal(Number.isFinite(item.y), true, `trial ${trial}: non-finite y`);
        assert.equal(Number.isFinite(item.width), true, `trial ${trial}: non-finite width`);
        assert.equal(Number.isFinite(item.height), true, `trial ${trial}: non-finite height`);
      }

      const pdfRes = await CanvasRenderer.renderDocumentToPdf(doc, { keyBytes });
      assert.equal(pdfRes.ok, true);
      const verified = verifyPdfStructure(pdfRes.pdfBytes);
      assert.equal(verified.pageCount, 1);

      const nonEmptyTextOps = ops.filter((o) => o.type === "fillText" && o.text.trim().length > 0);
      if (nonEmptyTextOps.length > 0) {
        assert.equal(verified.hasTextLayer, true);
        const hPt = sceneH * 0.5;
        const scaleY = hPt / sceneH;
        for (const tm of verified.tmLines) {
          const matched = nonEmptyTextOps.some((op) => {
            const expectedPdfY = hPt - op.y * scaleY;
            return Math.abs(tm.y - expectedPdfY) < 0.05;
          });
          assert.equal(
            matched,
            true,
            `trial ${trial}: PDF Tm y=${tm.y} did not match any Canvas fillText op`,
          );
        }
      }
    }
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});

Deno.test("Wire Multi-Page, Scaling, Preview Suffix & Safety Limits: 複数ページPDF・maxRenderWidth縮小・サフィックス抽出・上限ガードを検証する", async () => {
  const rt = await loadRealIworkRuntime();
  const originalParser = globalThis.ManabaExtIworkParser;
  const originalOffscreen = globalThis.OffscreenCanvas;
  const { SpyCanvas, ops } = createSpyCanvasClass();
  globalThis.ManabaExtIworkParser = rt.parser;
  globalThis.OffscreenCanvas = SpyCanvas;

  try {
    const iwa = buildIwaBytes(rt, [
      {
        id: 1,
        messages: [{
          type: 2,
          data: {
            size: { width: 1920, height: 1080 },
            slideTree: { slides: [ref(2), ref(3), ref(4)] },
          },
        }],
      },
      { id: 2, messages: [{ type: 4, data: { slide: ref(10), isHidden: false } }] },
      { id: 3, messages: [{ type: 4, data: { slide: ref(11), isHidden: true } }] },
      { id: 4, messages: [{ type: 4, data: { slide: ref(12), isHidden: false } }] },
      { id: 10, messages: [{ type: 5, data: { drawablesZOrder: [ref(20)] } }] },
      { id: 11, messages: [{ type: 5, data: { drawablesZOrder: [] } }] },
      { id: 12, messages: [{ type: 5, data: { drawablesZOrder: [ref(21)] } }] },
      {
        id: 20,
        messages: [{
          type: 7,
          data: {
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1800, y: 1000 }, size: { width: 80, height: 40 } },
                },
              },
              ownedStorage: ref(120),
            },
          },
        }],
      },
      { id: 120, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
      {
        id: 21,
        messages: [{
          type: 7,
          data: {
            super: {
              super: {
                super: {
                  geometry: { position: { x: 1800, y: 1000 }, size: { width: 80, height: 40 } },
                },
              },
              ownedStorage: ref(121),
            },
          },
        }],
      },
      { id: 121, messages: [{ type: 2001, data: { text: ["\uFFFC"] } }] },
    ]);

    const fakeSuffixPdf = new TextEncoder().encode("%PDF-1.4\n%suffix\n");
    const keyBytes = await buildKeyContainer(rt, {
      iwaFiles: { "Document.iwa": iwa },
      extraFiles: { "Metadata/preview.pdf": fakeSuffixPdf },
    });

    const prevRes = await Key2Pdf.tryExtractEmbeddedPreview(keyBytes);
    assert.equal(prevRes.ok, true);
    assert.equal(prevRes.source, "embedded-preview");
    assert.deepEqual(prevRes.pdfBytes, fakeSuffixPdf);

    const pdfRes = await Key2Pdf.renderKeyToPdf(keyBytes, {
      extractEmbeddedPreview: false,
      maxRenderWidth: 960,
    });
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.pageCount, 2);
    assert.ok(ops.some((o) => o.type === "scale" && o.sx === 0.5 && o.sy === 0.5));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "1"));
    assert.ok(ops.some((o) => o.type === "fillText" && o.text === "2"));

    const verified = verifyPdfStructure(pdfRes.pdfBytes);
    assert.equal(verified.pageCount, 2);
    assert.equal(verified.hasTextLayer, true);
    assert.equal(verified.tmLines.length, 2);

    await assert.rejects(
      () => rt.parser.__decodeRaw(keyBytes.buffer, { maxObjects: 2 }),
      /safety limit/,
    );
    await assert.rejects(
      () => rt.parser.__decodeRaw(keyBytes.buffer, { maxUncompressedBytes: 16 }),
      /more uncompressed data than allowed|safety limit/,
    );
  } finally {
    globalThis.ManabaExtIworkParser = originalParser;
    globalThis.OffscreenCanvas = originalOffscreen;
  }
});
