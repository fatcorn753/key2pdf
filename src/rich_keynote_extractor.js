// src/rich_keynote_extractor.js — Keynote (.key / .iwa) からグループ・接続線・スタイル・文字ランを含むリッチシーンを抽出

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const DEFAULT_SCENE_WIDTH = 1920;
  const DEFAULT_SCENE_HEIGHT = 1080;

  /**
   * 参照オブジェクトから文字列 ID を取り出す
   * @param {{ identifier?: string | number | bigint } | null | undefined} ref
   * @returns {string | undefined}
   */
  function refId(ref) {
    return ref?.identifier == null ? undefined : String(ref.identifier);
  }

  /**
   * Keynote カラー構造体を rgba() 文字列へ変換する
   * @param {{ r?: number, g?: number, b?: number, a?: number } | null | undefined} color
   * @returns {string | undefined}
   */
  function toRgba(color) {
    if (!color || ![color.r, color.g, color.b].every(Number.isFinite)) {
      return undefined;
    }
    const ch = (v) => Math.round(Math.min(1, Math.max(0, Number(v))) * 255);
    const alpha = Number.isFinite(color.a) ? Math.min(1, Math.max(0, Number(color.a))) : 1;
    return `rgba(${ch(color.r)}, ${ch(color.g)}, ${ch(color.b)}, ${alpha})`;
  }

  /**
   * オブジェクトの Geometry を取得する
   * @param {object} data
   * @returns {object | undefined}
   */
  function getGeometry(data) {
    return data?.super?.geometry || data?.super?.super?.geometry ||
      data?.super?.super?.super?.geometry;
  }

  /**
   * PathSource を取得する (2011 ShapeInfo や 3009 ConnectionLine は data.super.pathsource に格納される)
   * @param {object} data
   * @returns {object | undefined}
   */
  function getPathSource(data) {
    return data?.pathsource || data?.super?.pathsource || data?.super?.super?.pathsource;
  }

  /**
   * Storage 参照 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getStorageId(data) {
    return (
      refId(data?.ownedStorage) ||
      refId(data?.deprecatedStorage) ||
      refId(data?.super?.ownedStorage) ||
      refId(data?.super?.deprecatedStorage)
    );
  }

  /**
   * Style 参照 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getStyleId(data) {
    return (
      refId(data?.style) ||
      refId(data?.super?.style) ||
      refId(data?.super?.super?.style) ||
      refId(data?.super?.super?.super?.style)
    );
  }

  /**
   * スタイル継承親 ID を取得する
   * @param {object} data
   * @returns {string | undefined}
   */
  function getParentStyleId(data) {
    return (
      refId(data?.super?.parent) ||
      refId(data?.super?.super?.parent) ||
      refId(data?.super?.super?.super?.parent)
    );
  }

  /**
   * Alignment 数値を CSS 揃えへ正規化する
   * Keynote alignment: 0=left, 1=right, 2=center, 3=justify, 4=natural(left)
   * @param {number} val
   * @returns {"left" | "center" | "right"}
   */
  function normalizeAlignment(val) {
    if (val === 2) return "center";
    if (val === 1) return "right";
    return "left";
  }

  /**
   * ShapeStyleArchive (type 2025) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveShapeStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        fillColor: null,
        strokeColor: null,
        strokeWidth: 0,
        dashPattern: null,
        headLineEnd: null,
        tailLineEnd: null,
        verticalAlign: "top",
        padding: { top: 4, right: 4, bottom: 4, left: 4 },
        opacity: 1,
      };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msgs = (entry?.messages || []).filter((m) =>
      m?.info?.type === 2025 || m?.info?.type === 3015
    );
    if (msgs.length === 0) {
      return resolveShapeStyle(un, undefined, visited);
    }

    const parentId = msgs.map((m) => getParentStyleId(m.data)).find(Boolean);
    const resolved = resolveShapeStyle(un, parentId, visited);

    for (const msg of msgs) {
      const propsList = [msg.data?.super?.shapeProperties, msg.data?.shapeProperties].filter(
        Boolean,
      );
      for (const sp of propsList) {
        if (sp.fill && typeof sp.fill === "object") {
          // fill: {} は親の fill を明示的に透過で上書きする意味
          resolved.fillColor = sp.fill.color ? toRgba(sp.fill.color) || null : null;
        }
        if (sp.stroke && typeof sp.stroke === "object") {
          const patternType = sp.stroke.pattern?.type;
          if (patternType === 2) {
            resolved.strokeWidth = 0;
            resolved.strokeColor = null;
          } else {
            if (sp.stroke.color) {
              resolved.strokeColor = toRgba(sp.stroke.color) || "#000000";
            }
            if (Number.isFinite(sp.stroke.width)) {
              resolved.strokeWidth = Number(sp.stroke.width);
            }
            const rawDash = sp.stroke.pattern?.pattern;
            if (
              patternType !== 1 &&
              Array.isArray(rawDash) &&
              rawDash.some((n) => Number(n) > 0)
            ) {
              resolved.dashPattern = rawDash.filter((n) => Number(n) > 0).map(Number);
            } else if (patternType === 1) {
              resolved.dashPattern = null;
            }
          }
        }
        if (sp.headLineEnd && typeof sp.headLineEnd === "object") {
          resolved.headLineEnd = parseLineEnd(sp.headLineEnd);
        }
        if (sp.tailLineEnd && typeof sp.tailLineEnd === "object") {
          resolved.tailLineEnd = parseLineEnd(sp.tailLineEnd);
        }
        if (Number.isFinite(sp.verticalAlignment)) {
          resolved.verticalAlign = sp.verticalAlignment === 1
            ? "middle"
            : sp.verticalAlignment === 2
            ? "bottom"
            : "top";
        }
        if (sp.paddingNull === true) {
          resolved.padding = { top: 0, right: 0, bottom: 0, left: 0 };
        } else if (sp.padding) {
          resolved.padding = {
            top: Number(sp.padding.top || 0),
            right: Number(sp.padding.right || 0),
            bottom: Number(sp.padding.bottom || 0),
            left: Number(sp.padding.left || 0),
          };
        }
        if (Number.isFinite(sp.opacity)) {
          resolved.opacity = Number(sp.opacity);
        }
        if (sp.paragraphStyleNull === true) {
          delete resolved.paragraphStyle;
        } else if (sp.paragraphStyle) {
          resolved.paragraphStyle = refId(sp.paragraphStyle);
        }
      }
    }
    return resolved;
  }

  /**
   * ColumnStyleArchive (type 2024) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveColumnStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) return {};
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 2024);
    if (!msg) return {};

    const next = resolveColumnStyle(un, getParentStyleId(msg.data), visited);
    const cp = msg.data?.columnProperties;
    if (!cp) return next;

    if (Number.isFinite(cp.verticalAlignment)) {
      next.verticalAlign = cp.verticalAlignment === 1
        ? "middle"
        : cp.verticalAlignment === 2
        ? "bottom"
        : "top";
    }
    if (cp.paddingNull === true) {
      next.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    } else if (cp.padding) {
      next.padding = {
        top: Number(cp.padding.top || 0),
        right: Number(cp.padding.right || 0),
        bottom: Number(cp.padding.bottom || 0),
        left: Number(cp.padding.left || 0),
      };
    }
    return next;
  }

  /**
   * 矢尻定義を正規化する
   * @param {object} endObj
   * @returns {object | null}
   */
  function parseLineEnd(endObj) {
    if (!endObj || endObj.identifier === "none") return null;
    const elements = endObj.path?.elements || [];
    if (elements.length === 0 && !endObj.identifier) return null;
    return {
      identifier: endObj.identifier || "arrow",
      isFilled: endObj.isFilled !== false,
      endPoint: endObj.endPoint || null,
      elements,
    };
  }

  /**
   * 文字・段落スタイル (type 2021 / 2022) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveCharParaStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) return {};
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) =>
      m?.info?.type === 2021 || m?.info?.type === 2022
    );
    if (!msg) return {};

    const parent = resolveCharParaStyle(un, getParentStyleId(msg.data), visited);
    const cp = msg.data?.charProperties || {};
    const pp = msg.data?.paraProperties || {};

    const next = { ...parent };
    if (Number.isFinite(cp.fontSize) && Number(cp.fontSize) > 0) {
      next.fontSize = Number(cp.fontSize);
    }
    if (cp.fontNameNull === true) {
      delete next.fontName;
    } else if (cp.fontName) {
      next.fontName = String(cp.fontName);
    }
    if (cp.fontColorNull === true) {
      delete next.color;
    } else {
      const fg = toRgba(cp.fontColor || cp.tsdFill?.color);
      if (fg) next.color = fg;
    }
    if (cp.backgroundColorNull === true) {
      next.backgroundColor = null;
    } else if (cp.backgroundColor) {
      next.backgroundColor = toRgba(cp.backgroundColor) || next.backgroundColor;
    }
    if (typeof cp.bold === "boolean") next.bold = cp.bold;
    if (typeof cp.italic === "boolean") next.italic = cp.italic;
    if (Number.isFinite(cp.underline)) next.underline = Number(cp.underline) > 0;
    if (Number.isFinite(cp.strikethru)) next.strikethru = Number(cp.strikethru) > 0;

    if (Number.isFinite(pp.alignment)) {
      next.align = normalizeAlignment(Number(pp.alignment));
    }
    if (pp.lineSpacingNull === true) {
      delete next.lineHeight;
      delete next.lineSpacing;
    } else if (pp.lineSpacing && Number.isFinite(pp.lineSpacing.amount)) {
      const mode = Number.isFinite(pp.lineSpacing.mode) ? Number(pp.lineSpacing.mode) : 0;
      const amount = Number(pp.lineSpacing.amount);
      if (mode === 0) {
        if (amount > 0) {
          next.lineHeight = amount;
          next.lineSpacing = { mode: 0, amount };
        }
      } else if (mode >= 1 && mode <= 4 && amount >= 0) {
        next.lineSpacing = { mode, amount };
        if (mode === 2 && amount > 0) {
          delete next.lineHeight;
        }
      }
    }
    if (Number.isFinite(pp.spaceBefore)) next.spaceBefore = Number(pp.spaceBefore);
    if (Number.isFinite(pp.spaceAfter)) next.spaceAfter = Number(pp.spaceAfter);
    if (Number.isFinite(pp.leftIndent)) next.leftIndent = Number(pp.leftIndent);
    if (Number.isFinite(pp.firstLineIndent)) next.firstLineIndent = Number(pp.firstLineIndent);
    if (Number.isFinite(pp.rightIndent)) next.rightIndent = Number(pp.rightIndent);

    return next;
  }

  /**
   * TSWP Storage (type 2001) から段落・文字ラン単位の装飾済みテキスト配列を抽出する
   * @param {Map<string, object>} un
   * @param {string | undefined} storageId
   * @param {{ slideNumber?: number, isPlaceholder?: boolean, defaultFontSize?: number, defaultBold?: boolean, defaultParaStyleId?: string }} options
   * @returns {{ plainText: string, paragraphs: Array<object>, align: string, lineHeight: number, fontSize: number, color: string } | null}
   */
  function extractRichText(un, storageId, options = {}) {
    if (!storageId) return null;
    const storageMsg = (un.get(storageId)?.messages || []).find((m) => m?.info?.type === 2001)
      ?.data;
    if (!storageMsg) return null;

    let rawText = Array.isArray(storageMsg.text)
      ? storageMsg.text.join("")
      : String(storageMsg.text || "");
    if (!rawText) return null;

    // Keynote スライド番号プレースホルダ (\uFFFC) を実際のページ番号に置換
    // 本文中に \uFFFC が混在する場合はスタイル境界インデックスをずらさないようスライス後に除去する
    const isSlideNumOnly = rawText === "\uFFFC" && Boolean(options.slideNumber);
    if (isSlideNumOnly) {
      rawText = String(options.slideNumber);
    }
    if (!rawText.replace(/\uFFFC/g, "").trim()) return null;

    const paraEntries = normalizeStyleEntries(storageMsg.tableParaStyle?.entries);
    const charEntries = normalizeStyleEntries(storageMsg.tableCharStyle?.entries);
    const layoutEntries = normalizeStyleEntries(storageMsg.tableLayoutStyle?.entries);
    const layoutStyleId = findParaStyleIdAt(layoutEntries, 0);
    const layoutStyle = layoutStyleId ? resolveColumnStyle(un, layoutStyleId) : {};

    const splitPoints = new Set([0, rawText.length]);
    for (const e of paraEntries) {
      if (e.index > 0 && e.index < rawText.length) splitPoints.add(e.index);
    }
    for (const e of charEntries) {
      if (e.index > 0 && e.index < rawText.length) splitPoints.add(e.index);
    }
    for (let i = 0; i < rawText.length; i++) {
      if (rawText[i] === "\n") {
        splitPoints.add(i);
        if (i + 1 <= rawText.length) splitPoints.add(i + 1);
      }
    }

    const sortedPoints = [...splitPoints].sort((a, b) => a - b);
    const paragraphs = [];
    let currentRuns = [];
    let currentParaStyle = null;
    let lastFontSize;
    let lastFontName;

    const baseParaId = findParaStyleIdAt(paraEntries, 0) || options.defaultParaStyleId;
    const baseStyle = resolveCharParaStyle(un, baseParaId);

    const buildParagraph = (pStyle, runs, charStyleAtBreak = {}) => ({
      align: pStyle.align || baseStyle.align || "left",
      lineHeight: pStyle.lineHeight || baseStyle.lineHeight || 1.2,
      lineSpacing: pStyle.lineSpacing || baseStyle.lineSpacing || null,
      spaceBefore: Number(pStyle.spaceBefore || 0),
      spaceAfter: Number(pStyle.spaceAfter || 0),
      leftIndent: Number(pStyle.leftIndent || 0),
      firstLineIndent: Number(pStyle.firstLineIndent || 0),
      rightIndent: Number(pStyle.rightIndent || 0),
      fontSize: charStyleAtBreak.fontSize || pStyle.fontSize || lastFontSize ||
        baseStyle.fontSize || options.defaultFontSize || 24,
      fontName: charStyleAtBreak.fontName || pStyle.fontName || lastFontName ||
        baseStyle.fontName,
      runs,
    });

    for (let p = 0; p < sortedPoints.length - 1; p++) {
      const start = sortedPoints[p];
      const end = sortedPoints[p + 1];
      if (start >= end) continue;
      const slice = rawText.slice(start, end);

      if (slice === "\n") {
        const pStyle = currentParaStyle ||
          resolveCharParaStyle(un, findParaStyleIdAt(paraEntries, start) || baseParaId);
        const cId = currentRuns.length === 0 ? findStyleIdAt(charEntries, start) : undefined;
        const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
        paragraphs.push(buildParagraph(pStyle, currentRuns, cStyle));
        currentRuns = [];
        currentParaStyle = null;
        continue;
      }

      const cleanSlice = isSlideNumOnly ? slice : slice.replace(/\uFFFC/g, "");
      if (!cleanSlice) continue;

      const pId = findParaStyleIdAt(paraEntries, start) || baseParaId;
      const cId = findStyleIdAt(charEntries, start);
      const pResolved = resolveCharParaStyle(un, pId);
      const cResolved = cId ? resolveCharParaStyle(un, cId) : {};
      currentParaStyle = pResolved;

      const merged = {
        ...pResolved,
        ...cResolved,
      };
      const fontSize = merged.fontSize || options.defaultFontSize || 24;
      const bold = Boolean(merged.bold ?? options.defaultBold);
      const italic = Boolean(merged.italic);
      const color = merged.color || "#000000";
      lastFontSize = fontSize;
      if (merged.fontName) lastFontName = merged.fontName;

      currentRuns.push({
        text: cleanSlice,
        fontSize,
        fontName: merged.fontName,
        color,
        backgroundColor: merged.backgroundColor || null,
        bold,
        italic,
        underline: Boolean(merged.underline),
        strikethru: Boolean(merged.strikethru),
      });
    }

    if (currentRuns.length > 0 || paragraphs.length === 0) {
      const pStyle = currentParaStyle || baseStyle;
      paragraphs.push(buildParagraph(pStyle, currentRuns));
    }

    return {
      plainText: isSlideNumOnly ? rawText : rawText.replace(/\uFFFC/g, ""),
      paragraphs,
      align: baseStyle.align || "left",
      lineHeight: baseStyle.lineHeight || 1.2,
      lineSpacing: baseStyle.lineSpacing || null,
      fontSize: baseStyle.fontSize || options.defaultFontSize || 24,
      color: baseStyle.color || "#000000",
      layoutStyle,
    };
  }

  function normalizeStyleEntries(entries) {
    if (!Array.isArray(entries)) return [];
    return entries
      .map((e) => ({
        index: Number(e?.characterIndex || 0),
        id: refId(e?.object),
      }))
      .sort((a, b) => a.index - b.index);
  }

  function findStyleIdAt(sortedEntries, charIndex) {
    let found;
    for (const entry of sortedEntries) {
      if (entry.index <= charIndex) {
        // object 未設定エントリは「文字ラン修飾をデフォルトに戻す」境界を表すため undefined のまま上書きする
        found = entry.id;
      } else {
        break;
      }
    }
    return found;
  }

  function findParaStyleIdAt(sortedEntries, charIndex) {
    let found;
    for (const entry of sortedEntries) {
      if (entry.index <= charIndex) {
        // 段落テーブルで object 未設定のエントリは直前の段落スタイルを引き継ぐ
        if (entry.id !== undefined) found = entry.id;
      } else {
        break;
      }
    }
    return found;
  }

  /**
   * ローカル座標をグループの親座標＋回転へ変換する
   * @param {number} x
   * @param {number} y
   * @param {number} angleDeg
   * @param {number} childW
   * @param {number} childH
   * @param {{ offsetX: number, offsetY: number, width?: number, height?: number, angleDeg: number }} parentTransform
   */
  function applyParentTransform(x, y, angleDeg, childW, childH, parentTransform) {
    if (
      !parentTransform ||
      (parentTransform.offsetX === 0 && parentTransform.offsetY === 0 &&
        parentTransform.angleDeg === 0)
    ) {
      return { x, y, angleDeg };
    }
    if (parentTransform.angleDeg === 0) {
      return {
        x: parentTransform.offsetX + x,
        y: parentTransform.offsetY + y,
        angleDeg,
      };
    }
    const rad = (-parentTransform.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const pivotX = Number(parentTransform.width || 0) / 2;
    const pivotY = Number(parentTransform.height || 0) / 2;
    const halfW = Number(childW || 0) / 2;
    const halfH = Number(childH || 0) / 2;
    const dx = x + halfW - pivotX;
    const dy = y + halfH - pivotY;
    return {
      x: parentTransform.offsetX + pivotX + dx * cos - dy * sin - halfW,
      y: parentTransform.offsetY + pivotY + dx * sin + dy * cos - halfH,
      angleDeg: angleDeg + parentTransform.angleDeg,
    };
  }

  /**
   * 抽出したベジェパス要素を正規化する
   * @param {object} pathsource
   * @param {number} targetW
   * @param {number} targetH
   */
  function extractPathElements(pathsource, targetW, targetH) {
    const bps = pathsource?.bezierPathSource;
    const clps = pathsource?.connectionLinePathSource?.super;
    const src = bps || clps;
    if (!src?.path?.elements?.length) return null;

    const elements = src.path.elements.map((el) => ({
      type: Number(el.type),
      points: (el.points || []).map((pt) => ({ x: Number(pt.x || 0), y: Number(pt.y || 0) })),
    }));
    const natW = Number(src.naturalSize?.width || 0);
    const natH = Number(src.naturalSize?.height || 0);

    return {
      isConnection: Boolean(clps),
      elements,
      naturalWidth: natW,
      naturalHeight: natH,
      targetWidth: targetW,
      targetHeight: targetH,
      horizontalFlip: Boolean(pathsource?.horizontalFlip),
      verticalFlip: Boolean(pathsource?.verticalFlip),
    };
  }

  class RichKeynoteExtractor {
    /**
     * .key ファイルバイト列からリッチ描画用シーンを構築する
     * @param {ArrayBuffer | Uint8Array} inputBytes
     * @returns {Promise<{ scenes: Array<object>, decodedMessages: number, skippedFrames: number }>}
     */
    static async extractDocument(inputBytes) {
      const parser = globalThis.ManabaExtIworkParser || root.__rawIworkParser;
      if (!parser?.__decodeRaw) {
        throw new Error("iwork_parser_raw_bridge_unavailable");
      }

      const buffer = inputBytes instanceof Uint8Array
        ? inputBytes.buffer.slice(
          inputBytes.byteOffset,
          inputBytes.byteOffset + inputBytes.byteLength,
        )
        : inputBytes;

      const decoded = await parser.__decodeRaw(buffer);
      const { zip, limits, objects: un, decodedMessages, skippedFrames, helpers } = decoded;

      const docMsg = [...un.values()]
        .flatMap((entry) => entry.messages || [])
        .find((m) => m?.info?.type === 2)?.data;

      const slideNodeIds = [];
      const visitedNodes = new Set();
      const collectSlideNodes = (nodeId) => {
        if (!nodeId || visitedNodes.has(nodeId)) return;
        visitedNodes.add(nodeId);
        const nodeMsg = (un.get(nodeId)?.messages || []).find((m) => m?.info?.type === 4)?.data;
        if (!nodeMsg) return;
        if (refId(nodeMsg.slide)) slideNodeIds.push(nodeId);
        for (const childRef of nodeMsg.children || []) {
          collectSlideNodes(refId(childRef));
        }
      };

      for (const sRef of docMsg?.slideTree?.slides || []) {
        collectSlideNodes(refId(sRef));
      }
      collectSlideNodes(refId(docMsg?.slideTree?.rootSlideNode));

      const sceneW = Math.max(320, Number(docMsg?.size?.width) || DEFAULT_SCENE_WIDTH);
      const sceneH = Math.max(240, Number(docMsg?.size?.height) || DEFAULT_SCENE_HEIGHT);
      const dataFiles = Object.keys(zip.files).filter((f) => /(?:^|\/)data\//i.test(f));

      const scenes = [];
      for (const [slideIdx, nodeId] of slideNodeIds.entries()) {
        const nodeData = (un.get(nodeId)?.messages || []).find((m) => m?.info?.type === 4)?.data;
        const slideId = refId(nodeData?.slide);
        const slideData = slideId
          ? (un.get(slideId)?.messages || []).find((m) => m?.info?.type === 5)?.data
          : null;
        if (!slideData) continue;

        const items = [];
        const itemBoundsById = new Map();
        const zState = { value: 0 };

        const walkDrawable = async (drawableId, parentTransform) => {
          if (!drawableId) return;
          const objEntry = un.get(drawableId);
          const primary = objEntry?.messages?.[0];
          if (!primary) return;

          const type = primary.info?.type;
          const data = primary.data || {};
          const geom = getGeometry(data);
          const rawX = Number(geom?.position?.x || 0);
          const rawY = Number(geom?.position?.y || 0);
          const rawAngle = Number(geom?.angle || 0);
          const geomW = Number(geom?.size?.width || 0);
          const geomH = Number(geom?.size?.height || 0);
          const pathsource = getPathSource(data);
          const natSize = pathsource?.bezierPathSource?.naturalSize ||
            pathsource?.connectionLinePathSource?.super?.naturalSize;
          const natW = Number(natSize?.width || 0);
          const natH = Number(natSize?.height || 0);

          const isTextBox = Boolean(data.isTextBox) || type === 7;
          const shapeStyle = resolveShapeStyle(un, getStyleId(data));

          // テキストボックスは geometry.size が (0,0) でも naturalSize に実寸が入っている
          const hasExplicitZeroLine = !isTextBox && geom?.size &&
            ((geomW > 0 && geomH === 0) || (geomW === 0 && geomH > 0));
          const resolvedW = geomW > 0 ? geomW : natW > 0 ? natW : sceneW;
          const resolvedH = hasExplicitZeroLine ? geomH : geomH > 0 ? geomH : natH > 0 ? natH : 48;

          const pos = applyParentTransform(
            rawX,
            rawY,
            rawAngle,
            geomW || natW,
            geomH || natH,
            parentTransform,
          );

          // 3008: TSD.GroupArchive (グループを再帰展開)
          if (type === 3008) {
            const nextTransform = {
              offsetX: pos.x,
              offsetY: pos.y,
              width: geomW,
              height: geomH,
              angleDeg: pos.angleDeg,
            };
            for (const childRef of data.children || []) {
              await walkDrawable(refId(childRef), nextTransform);
            }
            return;
          }

          const itemBounds = {
            x: pos.x,
            y: pos.y,
            width: resolvedW,
            height: resolvedH,
            angle: pos.angleDeg,
          };
          itemBoundsById.set(drawableId, itemBounds);

          // 3005: ImageArchive
          if (type === 3005) {
            const mediaId = refId(data.data);
            const mediaPath = helpers.findDataFile(dataFiles, mediaId);
            let bytes = null;
            let mimeType = "image/png";
            if (mediaPath) {
              const fileObj = zip.file(mediaPath);
              if (fileObj) {
                bytes = await helpers.readZipBytes(fileObj, mediaPath, limits);
                mimeType = helpers.detectMime(mediaPath);
              }
            }
            items.push({
              id: drawableId,
              kind: "image",
              zIndex: zState.value++,
              x: pos.x,
              y: pos.y,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
              bytes,
              mimeType,
            });
            return;
          }

          // 5021: Chart
          if (type === 5021) {
            const chart = helpers.parseChart(data);
            if (chart) {
              items.push({
                id: drawableId,
                kind: "chart",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: resolvedW,
                height: resolvedH,
                angle: pos.angleDeg,
                chart,
              });
            }
            return;
          }

          // 6000: Table
          if (type === 6000) {
            const modelId = refId(data.tableModel);
            const modelData = modelId
              ? (un.get(modelId)?.messages || []).find((m) => m?.info?.type === 6001)?.data
              : null;
            const rowCount = Math.max(0, Number(modelData?.numberOfRows || 0));
            const colCount = Math.max(0, Number(modelData?.numberOfColumns || 0));
            if (geom && rowCount > 0 && colCount > 0) {
              const rows = helpers.parseTableRows(un, modelData);
              items.push({
                id: drawableId,
                kind: "table",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: geomW || undefined,
                height: geomH || undefined,
                rows,
                columnWidths: Array.from(
                  { length: colCount },
                  () => geomW ? geomW / colCount : Number(modelData.defaultColumnWidth || 98),
                ),
                rowHeights: Array.from(
                  { length: rowCount },
                  () => geomH ? geomH / rowCount : Number(modelData.defaultRowHeight || 22),
                ),
                headerRows: Number(modelData.numberOfHeaderRows || 0),
                headerColumns: Number(modelData.numberOfHeaderColumns || 0),
                alternatingRows: true,
                fontSize: 28,
              });
            }
            return;
          }

          // 3009: ConnectionLineArchive (遷移図の曲線・直線矢印等)
          if (type === 3009) {
            const pathInfo = extractPathElements(pathsource, resolvedW, resolvedH);
            if (pathInfo) {
              items.push({
                id: drawableId,
                kind: "connection",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: resolvedW,
                height: resolvedH,
                angle: pos.angleDeg,
                connectedFromId: refId(data.connectedFrom),
                connectedToId: refId(data.connectedTo),
                pathInfo,
                shapeStyle,
              });
            }
            return;
          }

          // 2011 / 3004 / 7: Shape / TextBox / SlideNumber Placeholder
          const storageId = getStorageId(data);
          const defaultParaStyleId = shapeStyle?.paragraphStyle;

          const richText = extractRichText(un, storageId, {
            slideNumber: slideIdx + 1,
            isPlaceholder: type === 7,
            defaultFontSize: data.kind === 2 ? 48 : data.kind === 3 ? 28 : 24,
            defaultBold: data.kind === 2,
            defaultParaStyleId,
          });
          const effectiveVerticalAlign = richText?.layoutStyle?.verticalAlign ||
            shapeStyle.verticalAlign;
          const effectivePadding = richText?.layoutStyle?.padding || shapeStyle.padding;

          const hasVisibleShape = Boolean(shapeStyle.fillColor) ||
            shapeStyle.strokeWidth > 0 ||
            Boolean(shapeStyle.headLineEnd) ||
            Boolean(shapeStyle.tailLineEnd);

          const pathInfo = hasVisibleShape
            ? extractPathElements(pathsource, resolvedW, resolvedH)
            : null;

          // 自動サイズテキストボックス (geomW===0 / geomH===0) の実際の左上座標を計算
          let resolvedX = pos.x;
          let resolvedY = pos.y;
          if (richText) {
            if (geomW === 0 && natW > 0) {
              if (richText.align === "center") resolvedX = pos.x - natW / 2;
              else if (richText.align === "right") resolvedX = pos.x - natW;
            }
            if (geomH === 0 && natH > 0) {
              if (effectiveVerticalAlign === "middle") resolvedY = pos.y - natH / 2;
              else if (effectiveVerticalAlign === "bottom") resolvedY = pos.y - natH;
            }
            itemBoundsById.set(drawableId, {
              x: resolvedX,
              y: resolvedY,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
            });
          }

          const hasExplicitBox = geomW > 0 && geomH > 0;
          const isAutoSizedShapeText = Boolean(richText) && (geomW === 0 || geomH === 0) &&
            !hasExplicitZeroLine;

          if (hasVisibleShape && !isAutoSizedShapeText) {
            items.push({
              id: drawableId,
              kind: "shape",
              zIndex: zState.value++,
              x: resolvedX,
              y: resolvedY,
              width: resolvedW,
              height: resolvedH,
              angle: pos.angleDeg,
              shapeStyle,
              pathInfo,
              isLine: hasExplicitZeroLine,
            });
          }

          if (richText) {
            const { layoutStyle: _layoutStyle, ...richTextFields } = richText;
            items.push({
              id: `text-${drawableId}`,
              kind: "text",
              zIndex: zState.value++,
              x: pos.x,
              y: pos.y,
              resolvedX,
              resolvedY,
              width: resolvedW,
              height: resolvedH,
              geomWidth: geomW,
              geomHeight: geomH,
              hasExplicitBox,
              naturalWidth: natW,
              naturalHeight: natH,
              angle: pos.angleDeg,
              padding: effectivePadding,
              verticalAlign: effectiveVerticalAlign,
              boxShapeStyle: isAutoSizedShapeText && hasVisibleShape ? shapeStyle : null,
              ...richTextFields,
            });
          }
        };

        const rootTransform = { offsetX: 0, offsetY: 0, angleDeg: 0 };
        for (const dRef of slideData.drawablesZOrder || slideData.ownedDrawables || []) {
          await walkDrawable(refId(dRef), rootTransform);
        }

        // 接続線へ接続先ボックスの座標を紐づける
        for (const item of items) {
          if (item.kind === "connection") {
            item.fromBounds = item.connectedFromId
              ? itemBoundsById.get(item.connectedFromId) || null
              : null;
            item.toBounds = item.connectedToId
              ? itemBoundsById.get(item.connectedToId) || null
              : null;
          }
        }

        scenes.push({
          id: `slide-${slideIdx + 1}`,
          slideNumber: slideIdx + 1,
          width: sceneW,
          height: sceneH,
          items,
        });
      }

      return { scenes, decodedMessages, skippedFrames };
    }
  }

  root.RichKeynoteExtractor = RichKeynoteExtractor;
})();
