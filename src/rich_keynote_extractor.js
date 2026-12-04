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
   * GradientArchive を正規化する
   * @param {object} grad
   * @returns {object | null}
   */
  function parseGradient(grad) {
    if (!grad || !Array.isArray(grad.stops) || grad.stops.length === 0) return null;
    const stops = grad.stops
      .map((st) => ({
        fraction: Number.isFinite(st?.fraction) ? Math.min(1, Math.max(0, Number(st.fraction))) : 0,
        color: toRgba(st?.color) || "rgba(0, 0, 0, 1)",
      }))
      .sort((a, b) => a.fraction - b.fraction);
    if (stops.length === 0) return null;
    return {
      type: Number(grad.type || 0) === 1 ? "radial" : "linear",
      angle: Number(grad.anglegradient?.gradientangle || 0),
      opacity: Number.isFinite(grad.opacity) ? Number(grad.opacity) : 1,
      stops,
    };
  }

  /**
   * FillArchive (color / gradient / image) を共通解析する
   * @param {object} fillObj
   * @returns {{ fillColor: string | null, fillGradient: object | null, fillImage: object | null }}
   */
  function parseFillArchive(fillObj) {
    if (!fillObj || typeof fillObj !== "object") {
      return { fillColor: null, fillGradient: null, fillImage: null };
    }
    if (fillObj.gradient) {
      return {
        fillColor: null,
        fillGradient: parseGradient(fillObj.gradient),
        fillImage: null,
      };
    }
    if (fillObj.image) {
      const mediaId = refId(fillObj.image.imagedata) || refId(fillObj.image.databaseImagedata);
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: mediaId
          ? {
            mediaId,
            technique: Number(fillObj.image.technique ?? 3),
            fillWidth: Number(fillObj.image.fillsize?.width || 0),
            fillHeight: Number(fillObj.image.fillsize?.height || 0),
          }
          : null,
      };
    }
    if (fillObj.color) {
      return {
        fillColor: toRgba(fillObj.color) || null,
        fillGradient: null,
        fillImage: null,
      };
    }
    return { fillColor: null, fillGradient: null, fillImage: null };
  }

  /**
   * ShadowArchive を正規化する
   * @param {object | undefined} shadowObj
   * @returns {object | null}
   */
  function parseShadowArchive(shadowObj) {
    if (!shadowObj || shadowObj.isEnabled === false) return null;
    if (
      shadowObj.isEnabled !== true &&
      !shadowObj.color &&
      !Number.isFinite(shadowObj.offset) &&
      !Number.isFinite(shadowObj.radius)
    ) {
      return null;
    }
    const baseColor = toRgba(shadowObj.color) || "rgba(0, 0, 0, 0.35)";
    const opacity = Number.isFinite(shadowObj.opacity)
      ? Math.min(1, Math.max(0, Number(shadowObj.opacity)))
      : null;
    let color = baseColor;
    if (opacity !== null) {
      const m = baseColor.match(
        /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
      );
      if (m) {
        const baseA = m[4] !== undefined ? Number(m[4]) : 1;
        color = `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${Number((baseA * opacity).toFixed(3))})`;
      }
    }
    return {
      color,
      angle: Number(shadowObj.angle || 315),
      offset: Number.isFinite(shadowObj.offset) ? Number(shadowObj.offset) : 4,
      radius: Number.isFinite(shadowObj.radius) ? Math.max(0, Number(shadowObj.radius)) : 4,
    };
  }

  /**
   * ShapeStyleArchive (type 2025 / 3015) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveShapeStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: null,
        strokeColor: null,
        strokeWidth: 0,
        strokeCap: null,
        strokeJoin: null,
        miterLimit: null,
        dashPattern: null,
        shadow: null,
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
          const parsedFill = parseFillArchive(sp.fill);
          resolved.fillColor = parsedFill.fillColor;
          resolved.fillGradient = parsedFill.fillGradient;
          resolved.fillImage = parsedFill.fillImage;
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
            if (Number.isFinite(sp.stroke.cap)) {
              const caps = ["butt", "round", "square"];
              resolved.strokeCap = caps[Number(sp.stroke.cap)] || null;
            }
            if (Number.isFinite(sp.stroke.join)) {
              const joins = ["miter", "round", "bevel"];
              resolved.strokeJoin = joins[Number(sp.stroke.join)] || null;
            }
            if (Number.isFinite(sp.stroke.miterLimit) && Number(sp.stroke.miterLimit) > 0) {
              resolved.miterLimit = Number(sp.stroke.miterLimit);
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
        if (sp.shadow && typeof sp.shadow === "object") {
          resolved.shadow = parseShadowArchive(sp.shadow);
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
   * SlideStyleArchive (type 9) の継承チェーンを解決し背景塗り・プレースホルダ可視性を取得する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {object}
   */
  function resolveSlideStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return {
        fillColor: null,
        fillGradient: null,
        fillImage: null,
        titlePlaceholderVisibility: true,
        bodyPlaceholderVisibility: true,
        objectPlaceholderVisibility: true,
        slideNumberPlaceholderVisibility: true,
      };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 9);
    if (!msg) {
      return resolveSlideStyle(un, undefined, visited);
    }

    const parentId = getParentStyleId(msg.data);
    const resolved = resolveSlideStyle(un, parentId, visited);
    const sp = msg.data?.slideProperties || msg.data?.super?.slideProperties;
    if (sp?.fill && typeof sp.fill === "object") {
      const parsedFill = parseFillArchive(sp.fill);
      resolved.fillColor = parsedFill.fillColor;
      resolved.fillGradient = parsedFill.fillGradient;
      resolved.fillImage = parsedFill.fillImage;
    }
    if (typeof sp?.titlePlaceholderVisibility === "boolean") {
      resolved.titlePlaceholderVisibility = sp.titlePlaceholderVisibility;
    }
    if (typeof sp?.bodyPlaceholderVisibility === "boolean") {
      resolved.bodyPlaceholderVisibility = sp.bodyPlaceholderVisibility;
    }
    if (typeof sp?.objectPlaceholderVisibility === "boolean") {
      resolved.objectPlaceholderVisibility = sp.objectPlaceholderVisibility;
    }
    if (typeof sp?.slideNumberPlaceholderVisibility === "boolean") {
      resolved.slideNumberPlaceholderVisibility = sp.slideNumberPlaceholderVisibility;
    }
    return resolved;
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
    if (cp.underlineColorNull === true) {
      delete next.underlineColor;
    } else if (cp.underlineColor) {
      next.underlineColor = toRgba(cp.underlineColor) || next.underlineColor;
    }
    if (cp.strikethruColorNull === true) {
      delete next.strikethruColor;
    } else if (cp.strikethruColor) {
      next.strikethruColor = toRgba(cp.strikethruColor) || next.strikethruColor;
    }
    if (Number.isFinite(cp.superscript)) next.superscript = Number(cp.superscript);
    if (Number.isFinite(cp.capitalization)) next.capitalization = Number(cp.capitalization);
    if (Number.isFinite(cp.tracking)) next.tracking = Number(cp.tracking);

    if (Number.isFinite(pp.alignment)) {
      next.align = normalizeAlignment(Number(pp.alignment));
    }
    if (pp.lineSpacingNull === true) {
      delete next.lineHeight;
      delete next.lineSpacing;
    } else if (pp.lineSpacing && typeof pp.lineSpacing === "object") {
      if (Number.isFinite(pp.lineSpacing.amount)) {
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
      } else {
        // Keynote のデフォルト lineSpacing: {} は倍率 1.0 を意味する
        next.lineHeight = 1.0;
        next.lineSpacing = { mode: 0, amount: 1.0 };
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
   * ListStyleArchive (type 2023) の継承チェーンを解決する
   * @param {Map<string, object>} un
   * @param {string | undefined} styleId
   * @param {Set<string>} [visited]
   * @returns {{ labelTypes: number[], strings: string[], numberTypes: number[], indents: number[], textIndents: number[] }}
   */
  function resolveListStyle(un, styleId, visited = new Set()) {
    if (!styleId || visited.has(styleId)) {
      return { labelTypes: [], strings: [], numberTypes: [], indents: [], textIndents: [] };
    }
    visited.add(styleId);

    const entry = un.get(styleId);
    const msg = (entry?.messages || []).find((m) => m?.info?.type === 2023);
    if (!msg) {
      return resolveListStyle(un, undefined, visited);
    }

    const parent = resolveListStyle(un, getParentStyleId(msg.data), visited);
    const d = msg.data || {};
    const mergeArr = (base, over) => {
      if (!Array.isArray(over) || over.length === 0) return base;
      const out = [...base];
      for (let i = 0; i < over.length; i++) {
        if (over[i] !== undefined && over[i] !== null) out[i] = over[i];
      }
      return out;
    };
    return {
      labelTypes: mergeArr(parent.labelTypes, d.labelTypes),
      strings: mergeArr(parent.strings, d.strings),
      numberTypes: mergeArr(parent.numberTypes, d.numberTypes),
      indents: mergeArr(parent.indents, d.indents),
      textIndents: mergeArr(parent.textIndents, d.textIndents),
    };
  }

  function toRoman(num, upper = true) {
    const map = [
      [1000, "M"],
      [900, "CM"],
      [500, "D"],
      [400, "CD"],
      [100, "C"],
      [90, "XC"],
      [50, "L"],
      [40, "XL"],
      [10, "X"],
      [9, "IX"],
      [5, "V"],
      [4, "IV"],
      [1, "I"],
    ];
    let n = Math.max(1, Math.floor(num));
    let res = "";
    for (const [val, sym] of map) {
      while (n >= val) {
        res += sym;
        n -= val;
      }
    }
    return upper ? res : res.toLowerCase();
  }

  function toAlpha(num, upper = true) {
    let n = Math.max(1, Math.floor(num));
    let res = "";
    while (n > 0) {
      n--;
      res = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + res;
      n = Math.floor(n / 26);
    }
    return res;
  }

  function formatListNumber(numType, count) {
    switch (Number(numType || 0)) {
      case 1:
        return `(${count})`;
      case 2:
        return `${count})`;
      case 3:
        return `${toRoman(count, true)}.`;
      case 4:
        return `(${toRoman(count, true)})`;
      case 5:
        return `${toRoman(count, true)})`;
      case 6:
        return `${toRoman(count, false)}.`;
      case 7:
        return `(${toRoman(count, false)})`;
      case 8:
        return `${toRoman(count, false)})`;
      case 9:
        return `${toAlpha(count, true)}.`;
      case 10:
        return `(${toAlpha(count, true)})`;
      case 11:
        return `${toAlpha(count, true)})`;
      case 12:
        return `${toAlpha(count, false)}.`;
      case 13:
        return `(${toAlpha(count, false)})`;
      case 14:
        return `${toAlpha(count, false)})`;
      default:
        return `${count}.`;
    }
  }

  function applyCapitalization(text, capType) {
    const t = String(text || "");
    if (capType === 1 || capType === 2) return t.toUpperCase();
    if (capType === 3) {
      return t.replace(/\b\p{L}/gu, (ch) => ch.toLocaleUpperCase());
    }
    return t;
  }

  /**
   * TSWP Storage (type 2001 / 2005) から段落・文字ラン単位の装飾済みテキスト配列を抽出する
   * @param {Map<string, object>} un
   * @param {string | undefined} storageId
   * @param {{ slideNumber?: number, isPlaceholder?: boolean, defaultFontSize?: number, defaultBold?: boolean, defaultParaStyleId?: string }} options
   * @returns {{ plainText: string, paragraphs: Array<object>, align: string, lineHeight: number, fontSize: number, color: string } | null}
   */
  function extractRichText(un, storageId, options = {}) {
    if (!storageId) return null;
    const storageMsg = (un.get(storageId)?.messages || []).find((m) =>
      m?.info?.type === 2001 || m?.info?.type === 2005
    )?.data;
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
    const listEntries = normalizeStyleEntries(storageMsg.tableListStyle?.entries);
    const paraDataEntries = Array.isArray(storageMsg.tableParaData?.entries)
      ? storageMsg.tableParaData.entries
        .map((e) => ({
          index: Number(e?.characterIndex || 0),
          level: Number(e?.first || 0),
        }))
        .sort((a, b) => a.index - b.index)
      : [];
    const layoutStyleId = findParaStyleIdAt(layoutEntries, 0);
    const layoutStyle = layoutStyleId ? resolveColumnStyle(un, layoutStyleId) : {};

    const findParaLevelAt = (charIndex) => {
      let lv = 0;
      for (const e of paraDataEntries) {
        if (e.index <= charIndex) lv = e.level;
        else break;
      }
      return Math.max(0, lv);
    };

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
    const listCounters = new Map();
    let paraStartCharIndex = 0;

    const buildParagraph = (pStyle, runs, charStyleAtBreak = {}, paraIndex = 0) => {
      const listId = findParaStyleIdAt(listEntries, paraIndex);
      const listLevel = findParaLevelAt(paraIndex);
      let listMarker = "";
      let listIndent = 0;
      if (listId) {
        const ls = resolveListStyle(un, listId);
        const lType = Number(ls.labelTypes?.[listLevel] ?? 0);
        if (lType === 2) {
          const str = ls.strings?.[listLevel];
          listMarker = str ? `${str} ` : "• ";
        } else if (lType === 3) {
          const prev = listCounters.get(listLevel) || 0;
          const nextCount = prev + 1;
          listCounters.set(listLevel, nextCount);
          // より深いレベルのカウンタをリセット
          for (const k of [...listCounters.keys()]) {
            if (k > listLevel) listCounters.delete(k);
          }
          listMarker = `${formatListNumber(ls.numberTypes?.[listLevel] ?? 0, nextCount)} `;
        } else if (lType === 1) {
          listMarker = "• ";
        }
        if (listMarker) {
          const textInd = Number(ls.textIndents?.[listLevel] || 0);
          const ind = Number(ls.indents?.[listLevel] || 0);
          listIndent = Math.max(textInd, ind);
        }
      }

      return {
        align: pStyle.align || baseStyle.align || "left",
        lineHeight: pStyle.lineHeight || baseStyle.lineHeight || 1.0,
        lineSpacing: pStyle.lineSpacing || baseStyle.lineSpacing || null,
        spaceBefore: Number(pStyle.spaceBefore || 0),
        spaceAfter: Number(pStyle.spaceAfter || 0),
        leftIndent: Math.max(Number(pStyle.leftIndent || 0), listIndent),
        firstLineIndent: Number(pStyle.firstLineIndent || 0),
        rightIndent: Number(pStyle.rightIndent || 0),
        listMarker,
        fontSize: charStyleAtBreak.fontSize || pStyle.fontSize || lastFontSize ||
          baseStyle.fontSize || options.defaultFontSize || 24,
        fontName: charStyleAtBreak.fontName || pStyle.fontName || lastFontName ||
          baseStyle.fontName,
        runs,
      };
    };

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
        paragraphs.push(buildParagraph(pStyle, currentRuns, cStyle, paraStartCharIndex));
        currentRuns = [];
        currentParaStyle = null;
        paraStartCharIndex = end;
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
        text: applyCapitalization(cleanSlice, merged.capitalization),
        fontSize: merged.capitalization === 2 ? Math.max(10, fontSize * 0.85) : fontSize,
        fontName: merged.fontName,
        color,
        backgroundColor: merged.backgroundColor || null,
        bold,
        italic,
        underline: Boolean(merged.underline),
        underlineColor: merged.underlineColor || null,
        strikethru: Boolean(merged.strikethru),
        strikethruColor: merged.strikethruColor || null,
        superscript: Number(merged.superscript || 0),
        tracking: Number.isFinite(merged.tracking) ? Number(merged.tracking) : 0,
      });
    }

    if (currentRuns.length > 0 || paragraphs.length === 0) {
      const pStyle = currentParaStyle || baseStyle;
      paragraphs.push(buildParagraph(pStyle, currentRuns, {}, paraStartCharIndex));
    } else if (rawText.endsWith("\n")) {
      // 末尾の改行の後ろは Keynote では空段落として 1 行分の高さを持つ。
      // 落とすと中央/下揃えの自動高さボックスが半行/1行ずれる
      const lastIdx = rawText.length - 1;
      const pStyle = resolveCharParaStyle(
        un,
        findParaStyleIdAt(paraEntries, lastIdx) || baseParaId,
      );
      const cId = findStyleIdAt(charEntries, lastIdx);
      const cStyle = cId ? resolveCharParaStyle(un, cId) : {};
      paragraphs.push(buildParagraph(pStyle, [], cStyle, rawText.length));
    }

    return {
      plainText: isSlideNumOnly ? rawText : rawText.replace(/\uFFFC/g, ""),
      paragraphs,
      align: baseStyle.align || "left",
      lineHeight: baseStyle.lineHeight || 1.0,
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
   * EditableBezierPathSourceArchive.subpaths を TSP.Path 相当の elements 配列へ変換する
   * @param {Array<object>} subpaths
   * @returns {Array<object>}
   */
  function convertEditableSubpaths(subpaths) {
    const elements = [];
    for (const sp of subpaths || []) {
      const nodes = sp?.nodes || [];
      if (nodes.length === 0) continue;
      const ptOf = (p) => ({ x: Number(p?.x || 0), y: Number(p?.y || 0) });
      const firstPt = ptOf(nodes[0].nodePoint);
      elements.push({ type: 1, points: [firstPt] });
      const segCount = sp.closed ? nodes.length : nodes.length - 1;
      for (let i = 0; i < segCount; i++) {
        const cur = nodes[i];
        const nxt = nodes[(i + 1) % nodes.length];
        const p0 = ptOf(cur.nodePoint);
        const p1 = ptOf(nxt.nodePoint);
        const outCp = cur.outControlPoint ? ptOf(cur.outControlPoint) : p0;
        const inCp = nxt.inControlPoint ? ptOf(nxt.inControlPoint) : p1;
        const isStraight = outCp.x === p0.x && outCp.y === p0.y && inCp.x === p1.x &&
          inCp.y === p1.y;
        if (isStraight) {
          elements.push({ type: 2, points: [p1] });
        } else {
          elements.push({ type: 4, points: [outCp, inCp, p1] });
        }
      }
      if (sp.closed) {
        elements.push({ type: 5, points: [] });
      }
    }
    return elements;
  }

  /**
   * 抽出したベジェ・パラメトリックパス要素を正規化する
   * @param {object} pathsource
   * @param {number} targetW
   * @param {number} targetH
   */
  function extractPathElements(pathsource, targetW, targetH) {
    if (!pathsource) return null;
    const bps = pathsource.bezierPathSource;
    const clps = pathsource.connectionLinePathSource?.super;
    const ebps = pathsource.editableBezierPathSource;
    const cps = pathsource.calloutPathSource;
    const sps = pathsource.scalarPathSource;
    const pps = pathsource.pointPathSource;
    const src = bps || clps;

    if (src?.path?.elements?.length) {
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
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    if (ebps?.subpaths?.length) {
      const elements = convertEditableSubpaths(ebps.subpaths);
      if (elements.length > 0) {
        return {
          isConnection: false,
          elements,
          naturalWidth: Number(ebps.naturalSize?.width || targetW),
          naturalHeight: Number(ebps.naturalSize?.height || targetH),
          targetWidth: targetW,
          targetHeight: targetH,
          horizontalFlip: Boolean(pathsource.horizontalFlip),
          verticalFlip: Boolean(pathsource.verticalFlip),
        };
      }
    }

    if (cps) {
      return {
        isConnection: false,
        elements: [],
        callout: {
          tailPosition: cps.tailPosition
            ? { x: Number(cps.tailPosition.x || 0), y: Number(cps.tailPosition.y || 0) }
            : { x: 20, y: (Number(cps.naturalSize?.height) || targetH) + 20 },
          tailSize: Number(cps.tailSize || 24),
          cornerRadius: Number(cps.cornerRadius || 12),
          centerTail: Boolean(cps.centerTail),
        },
        naturalWidth: Number(cps.naturalSize?.width || targetW),
        naturalHeight: Number(cps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    if (sps) {
      return {
        isConnection: false,
        elements: [],
        scalarType: Number(sps.type || 0),
        scalarValue: Number(sps.scalar || 0),
        naturalWidth: Number(sps.naturalSize?.width || targetW),
        naturalHeight: Number(sps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    if (pps) {
      return {
        isConnection: false,
        elements: [],
        pointType: Number(pps.type || 0),
        controlPoint: pps.point
          ? { x: Number(pps.point.x || 0), y: Number(pps.point.y || 0) }
          : null,
        naturalWidth: Number(pps.naturalSize?.width || targetW),
        naturalHeight: Number(pps.naturalSize?.height || targetH),
        targetWidth: targetW,
        targetHeight: targetH,
        horizontalFlip: Boolean(pathsource.horizontalFlip),
        verticalFlip: Boolean(pathsource.verticalFlip),
      };
    }

    return null;
  }

  /**
   * TST.HeaderStorageBucket (type 6006) から列幅・行高さを解決する
   * @param {Map<string, object>} un
   * @param {object | undefined} headerStorageOrRef
   * @param {number} count
   * @param {number} defaultSize
   * @param {number} targetTotal
   * @returns {number[]}
   */
  function extractTableHeaderSizes(un, headerStorageOrRef, count, defaultSize, targetTotal) {
    const sizes = Array(count).fill(defaultSize);
    const bucketRefs = [];
    const directId = refId(headerStorageOrRef);
    if (directId) {
      bucketRefs.push(directId);
    } else if (Array.isArray(headerStorageOrRef?.buckets)) {
      for (const bRef of headerStorageOrRef.buckets) {
        const bId = refId(bRef);
        if (bId) bucketRefs.push(bId);
      }
    }

    let hasExplicitSizes = false;
    for (const bId of bucketRefs) {
      const bucket = (un.get(bId)?.messages || []).find((m) => m?.info?.type === 6006)?.data;
      for (const hdr of bucket?.headers || []) {
        const idx = Number(hdr?.index);
        const sz = Number(hdr?.size);
        if (Number.isInteger(idx) && idx >= 0 && idx < count && Number.isFinite(sz) && sz > 0) {
          sizes[idx] = sz;
          hasExplicitSizes = true;
        }
      }
    }

    if (targetTotal > 0) {
      if (!hasExplicitSizes) {
        return Array(count).fill(targetTotal / count);
      }
      const sum = sizes.reduce((acc, v) => acc + v, 0);
      if (sum > 0 && Math.abs(sum - targetTotal) > 0.5) {
        const factor = targetTotal / sum;
        return sizes.map((v) => v * factor);
      }
    }
    return sizes;
  }

  function decodeCellId(cellIdObj) {
    if (!cellIdObj) return null;
    if (cellIdObj.expandedCoord) {
      return {
        row: Number(cellIdObj.expandedCoord.row || 0),
        col: Number(cellIdObj.expandedCoord.column || 0),
      };
    }
    if (Number.isFinite(cellIdObj.packedData)) {
      const p = Number(cellIdObj.packedData) >>> 0;
      return {
        row: p & 0xffff,
        col: (p >>> 16) & 0xff,
      };
    }
    return null;
  }

  /**
   * TST.MergeRegionMapArchive (type 6144) から結合セル範囲一覧を抽出する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @param {number} rowCount
   * @param {number} colCount
   * @returns {Array<{ row: number, col: number, rowSpan: number, colSpan: number }>}
   */
  function extractTableMerges(un, modelData, rowCount, colCount) {
    const mergeId = refId(modelData?.baseDataStore?.mergeRegionMap) || refId(modelData?.mergeOwner);
    if (!mergeId) return [];
    const mergeData = (un.get(mergeId)?.messages || []).find((m) => m?.info?.type === 6144)?.data;
    if (!mergeData?.cellRange?.length) return [];

    const merges = [];
    for (const cr of mergeData.cellRange) {
      const origin = decodeCellId(cr?.origin);
      const sz = cr?.size;
      if (!origin || !sz) continue;
      const colSpan = Number.isFinite(sz.numColumns)
        ? Number(sz.numColumns)
        : (Number(sz.packedData || 0) >>> 0) & 0xffff;
      const rowSpan = Number.isFinite(sz.numRows)
        ? Number(sz.numRows)
        : (Number(sz.packedData || 0) >>> 16) & 0xffff;
      if (
        origin.row >= 0 &&
        origin.col >= 0 &&
        origin.row < rowCount &&
        origin.col < colCount &&
        rowSpan >= 1 &&
        colSpan >= 1 &&
        (rowSpan > 1 || colSpan > 1)
      ) {
        merges.push({ row: origin.row, col: origin.col, rowSpan, colSpan });
      }
    }
    return merges;
  }

  /**
   * TST.RichTextPayloadArchive (type 6218) 由来のセルリッチテキストを補完する
   * @param {Map<string, object>} un
   * @param {object} modelData
   * @param {Array<Array<string>>} rows
   */
  function applyRichTextTableCells(un, modelData, rows) {
    const rtTableId = refId(modelData?.baseDataStore?.richTextTable);
    if (!rtTableId) return;
    const rtList = (un.get(rtTableId)?.messages || []).find((m) =>
      m?.info?.type === 6005 || m?.info?.type === 6201
    )?.data;
    if (!rtList?.entries?.length) return;

    const payloadByKey = new Map();
    for (const entry of rtList.entries) {
      const payloadId = refId(entry?.richTextPayload);
      const payload = payloadId
        ? (un.get(payloadId)?.messages || []).find((m) => m?.info?.type === 6218)?.data
        : null;
      if (!payload) continue;
      const storageId = refId(payload.storage);
      const rich = extractRichText(un, storageId, {});
      if (!rich?.plainText) continue;

      if (payload.cellid) {
        const coord = decodeCellId(payload.cellid);
        if (coord && rows[coord.row]?.[coord.col] !== undefined && !rows[coord.row][coord.col]) {
          rows[coord.row][coord.col] = rich.plainText;
        }
      }
      if (Number.isFinite(entry?.key)) {
        payloadByKey.set(Number(entry.key), rich.plainText);
      }
    }

    if (payloadByKey.size === 0) return;
    const tileSize = Math.max(1, Number(modelData?.baseDataStore?.tiles?.tileSize || 256));
    for (const tileRef of modelData?.baseDataStore?.tiles?.tiles || []) {
      const tileId = refId(tileRef?.tile);
      const tileData = tileId
        ? (un.get(tileId)?.messages || []).find((m) => m?.info?.type === 6002)?.data
        : null;
      const baseRow = Number(tileRef?.tileid || 0) * tileSize;
      for (const rInfo of tileData?.rowInfos || []) {
        const r = baseRow + Number(rInfo?.tileRowIndex || 0);
        const buf = rInfo?.cellStorageBuffer;
        const offs = rInfo?.cellOffsets;
        if (!rows[r] || !buf?.length || !offs?.length) continue;
        const dv = new DataView(offs.buffer, offs.byteOffset, offs.byteLength);
        const present = [];
        for (let c = 0; c < Math.min(rows[r].length, Math.floor(offs.length / 2)); c++) {
          const off = dv.getUint16(c * 2, true);
          if (off < 0xffff) present.push({ col: c, off });
        }
        for (let i = 0; i < present.length; i++) {
          const cur = present[i];
          const end = i + 1 < present.length ? present[i + 1].off : buf.length;
          if (cur.off + 16 <= end && buf[cur.off] === 5 && buf[cur.off + 1] === 9) {
            const cDv = new DataView(buf.buffer, buf.byteOffset + cur.off, end - cur.off);
            const flags = cDv.getUint32(8, true);
            let pos = 12;
            if (flags & 1) pos += 16;
            if (flags & 2) pos += 8;
            if (flags & 4) pos += 8;
            if ((flags & 8) && pos + 4 <= end - cur.off) {
              const key = cDv.getUint32(pos, true);
              const rtText = payloadByKey.get(key);
              if (rtText) rows[r][cur.col] = rtText;
            }
          }
        }
      }
    }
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
        if (refId(nodeMsg.slide) && nodeMsg.isHidden !== true) slideNodeIds.push(nodeId);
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

      const mediaCache = new Map();
      const loadMediaById = async (mediaId) => {
        if (!mediaId) return null;
        if (mediaCache.has(mediaId)) return mediaCache.get(mediaId);
        const mediaPath = helpers.findDataFile(dataFiles, mediaId);
        let loaded = null;
        if (mediaPath) {
          const fileObj = zip.file(mediaPath);
          if (fileObj) {
            const bytes = await helpers.readZipBytes(fileObj, mediaPath, limits);
            const mimeType = helpers.detectMime(mediaPath);
            loaded = { bytes, mimeType };
          }
        }
        mediaCache.set(mediaId, loaded);
        return loaded;
      };

      const KNOWN_DRAWABLE_TYPES = new Set([
        7,
        12,
        2011,
        3004,
        3005,
        3007,
        3008,
        3009,
        5021,
        6000,
      ]);

      const scenes = [];
      for (const [slideIdx, nodeId] of slideNodeIds.entries()) {
        const nodeData = (un.get(nodeId)?.messages || []).find((m) => m?.info?.type === 4)?.data;
        const slideId = refId(nodeData?.slide);
        const slideData = slideId
          ? (un.get(slideId)?.messages || []).find((m) => m?.info?.type === 5)?.data
          : null;
        if (!slideData) continue;

        const masterId = refId(slideData.templateSlide) || refId(slideData.master);
        const masterData = masterId
          ? (un.get(masterId)?.messages || []).find((m) =>
            m?.info?.type === 5 || m?.info?.type === 6
          )?.data
          : null;
        const slideStyleId = refId(slideData.style) || refId(masterData?.style);
        const background = resolveSlideStyle(un, slideStyleId);
        if (background.fillImage?.mediaId) {
          const bgMedia = await loadMediaById(background.fillImage.mediaId);
          background.fillImage = bgMedia ? { ...background.fillImage, ...bgMedia } : null;
        }

        const items = [];
        const itemBoundsById = new Map();
        const zState = { value: 0 };

        const masterPlaceholderIds = new Set(
          [
            refId(masterData?.titlePlaceholder),
            refId(masterData?.bodyPlaceholder),
            refId(masterData?.objectPlaceholder),
            refId(masterData?.slideNumberPlaceholder),
          ].filter(Boolean),
        );
        const slideNumPhId = refId(slideData.slideNumberPlaceholder);

        const isPlaceholderHidden = (drawableId, type, data) => {
          if (type !== 7 && type !== 12) return false;
          const kind = Number(data?.kind || 0);
          if (kind === 1 || (slideNumPhId && drawableId === slideNumPhId)) {
            if (nodeData?.isSlideNumberVisible === false) return true;
            if (docMsg?.slideNumbersVisible === false) return true;
            if (background.slideNumberPlaceholderVisibility === false) return true;
          }
          if (kind === 2 && background.titlePlaceholderVisibility === false) return true;
          if (kind === 3 && background.bodyPlaceholderVisibility === false) return true;
          if (kind === 4 && background.objectPlaceholderVisibility === false) return true;
          return false;
        };

        const walkDrawable = async (drawableId, parentTransform) => {
          if (!drawableId) return;
          const objEntry = un.get(drawableId);
          const primary = (objEntry?.messages || []).find((m) =>
            KNOWN_DRAWABLE_TYPES.has(m?.info?.type)
          ) ||
            objEntry?.messages?.[0];
          if (!primary) return;

          const type = primary.info?.type;
          const data = primary.data || {};
          if (isPlaceholderHidden(drawableId, type, data)) return;

          const geom = getGeometry(data);
          const rawX = Number(geom?.position?.x || 0);
          const rawY = Number(geom?.position?.y || 0);
          const rawAngle = Number(geom?.angle || 0);
          const geomW = Number(geom?.size?.width || 0);
          const geomH = Number(geom?.size?.height || 0);
          const pathsource = getPathSource(data);
          const natSize = pathsource?.bezierPathSource?.naturalSize ||
            pathsource?.connectionLinePathSource?.super?.naturalSize ||
            pathsource?.editableBezierPathSource?.naturalSize ||
            pathsource?.calloutPathSource?.naturalSize ||
            pathsource?.scalarPathSource?.naturalSize ||
            pathsource?.pointPathSource?.naturalSize;
          const natW = Number(natSize?.width || 0);
          const natH = Number(natSize?.height || 0);

          const isTextBox = Boolean(data.isTextBox) || type === 7 || type === 12;
          const shapeStyle = resolveShapeStyle(un, getStyleId(data));
          if (shapeStyle.fillImage?.mediaId) {
            const fillMedia = await loadMediaById(shapeStyle.fillImage.mediaId);
            shapeStyle.fillImage = fillMedia ? { ...shapeStyle.fillImage, ...fillMedia } : null;
          }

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

          // 3005: ImageArchive / 3007: MovieArchive (ポスター画像フォールバック)
          if (type === 3005 || type === 3007) {
            const mediaId = type === 3007
              ? (refId(data.posterImageData) || refId(data.databasePosterImageData))
              : refId(data.data);
            const media = await loadMediaById(mediaId);
            let maskRect = null;
            if (type === 3005) {
              const maskId = refId(data.mask);
              if (maskId) {
                const maskMsg = (un.get(maskId)?.messages || []).find((m) => m?.info?.type === 3006)
                  ?.data;
                const maskGeom = getGeometry(maskMsg);
                if (maskGeom?.size?.width > 0 && maskGeom?.size?.height > 0) {
                  maskRect = {
                    x: Number(maskGeom.position?.x || 0),
                    y: Number(maskGeom.position?.y || 0),
                    width: Number(maskGeom.size.width),
                    height: Number(maskGeom.size.height),
                  };
                }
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
              opacity: Number.isFinite(shapeStyle.opacity) ? shapeStyle.opacity : 1,
              maskRect,
              bytes: media?.bytes || null,
              mimeType: media?.mimeType || "image/png",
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
              applyRichTextTableCells(un, modelData, rows);
              const columnWidths = extractTableHeaderSizes(
                un,
                modelData?.baseDataStore?.columnHeaders,
                colCount,
                Number(modelData.defaultColumnWidth || 98),
                geomW,
              );
              const rowHeights = extractTableHeaderSizes(
                un,
                modelData?.baseDataStore?.rowHeaders,
                rowCount,
                Number(modelData.defaultRowHeight || 22),
                geomH,
              );
              const merges = extractTableMerges(un, modelData, rowCount, colCount);
              items.push({
                id: drawableId,
                kind: "table",
                zIndex: zState.value++,
                x: pos.x,
                y: pos.y,
                width: geomW || columnWidths.reduce((s, w) => s + w, 0),
                height: geomH || rowHeights.reduce((s, h) => s + h, 0),
                rows,
                columnWidths,
                rowHeights,
                merges,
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

          // 2011 / 3004 / 7 / 12: Shape / TextBox / Placeholder
          const storageId = getStorageId(data);
          const defaultParaStyleId = shapeStyle?.paragraphStyle;

          const richText = extractRichText(un, storageId, {
            slideNumber: slideIdx + 1,
            isPlaceholder: type === 7 || type === 12,
            defaultFontSize: data.kind === 2 ? 48 : data.kind === 3 ? 28 : 24,
            defaultBold: data.kind === 2,
            defaultParaStyleId,
          });
          const effectiveVerticalAlign = richText?.layoutStyle?.verticalAlign ||
            shapeStyle.verticalAlign;
          const effectivePadding = richText?.layoutStyle?.padding || shapeStyle.padding;

          const hasVisibleShape = Boolean(shapeStyle.fillColor) ||
            Boolean(shapeStyle.fillGradient) ||
            Boolean(shapeStyle.fillImage?.bytes) ||
            Boolean(shapeStyle.shadow) ||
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
              shapeFillColor: shapeStyle.fillColor || null,
              shapeFillGradient: shapeStyle.fillGradient || null,
              ...richTextFields,
            });
          }
        };

        const rootTransform = { offsetX: 0, offsetY: 0, angleDeg: 0 };
        if (masterData) {
          for (const dRef of masterData.drawablesZOrder || masterData.ownedDrawables || []) {
            const dId = refId(dRef);
            if (!dId || masterPlaceholderIds.has(dId)) continue;
            await walkDrawable(dId, rootTransform);
          }
        }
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
          background,
          items,
        });
      }

      return { scenes, decodedMessages, skippedFrames };
    }
  }

  root.RichKeynoteExtractor = RichKeynoteExtractor;
})();
