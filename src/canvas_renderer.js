// src/canvas_renderer.js — リッチ Keynote シーン（グループ・曲線矢印・文字ラン・透過枠・表）を 2D Canvas へ高精細描画

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const DEFAULT_MAX_RENDER_WIDTH = 1920;
  const DEFAULT_JPEG_QUALITY = 0.92;
  const SANS_FONT_STACK =
    '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
  const SERIF_FONT_STACK =
    '"Hiragino Mincho ProN", "Yu Mincho", "MS PMincho", "Times New Roman", "Noto Serif JP", Georgia, serif';
  const ROUNDED_FONT_STACK =
    '"Hiragino Maru Gothic ProN", "Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';
  const MONO_FONT_STACK =
    '"Menlo", "Monaco", "SFMono-Regular", "Consolas", "Noto Sans Mono CJK JP", monospace';

  const POSTSCRIPT_FAMILY_MAP = [
    [/^HiraKakuProN/i, '"Hiragino Kaku Gothic ProN", "Hiragino Sans"'],
    [/^HiraginoSans/i, '"Hiragino Sans"'],
    [/^HiraMinProN/i, '"Hiragino Mincho ProN"'],
    [/^HiraMaruProN/i, '"Hiragino Maru Gothic ProN"'],
    [/^YuGo/i, '"Yu Gothic"'],
    [/^YuMin/i, '"Yu Mincho"'],
    [/^HelveticaNeue/i, '"Helvetica Neue"'],
    [/^Helvetica/i, '"Helvetica"'],
    [/^TimesNewRoman/i, '"Times New Roman"'],
    [/^CourierNew/i, '"Courier New"'],
    [/^AvenirNext/i, '"Avenir Next"'],
    [/^SFPro/i, '"SF Pro Display", "SF Pro Text"'],
  ];

  function isMonoFont(fontName) {
    return /menlo|monaco|courier|consolas|sfmono|sourcecodepro|firacode|jetbrains|inconsolata|mono/i
      .test(String(fontName || ""));
  }

  function isSerifFont(fontName) {
    return /mincho|minpron|times|georgia|palatino|baskerville|garamond|cochin|serif/i
      .test(String(fontName || ""));
  }

  function isRoundedFont(fontName) {
    return /maru|round/i.test(String(fontName || ""));
  }

  function isCjkFont(fontName) {
    return /hira|hiragino|yugo|yumin|noto.*(?:jp|cjk|sc|tc|kr)|meiryo|gothic|mincho|osaka|toppan|tsukushi/i
      .test(String(fontName || ""));
  }

  function hasCjkChars(text) {
    return /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(String(text || ""));
  }

  function resolveFontWeight(run) {
    if (run?.bold) return "700";
    const fn = String(run?.fontName || "");
    if (/(?:bold|heavy|black|extrab|ultrab|-w[7-9]\b)/i.test(fn)) return "700";
    if (/(?:semibold|demibold|-w[56]\b)/i.test(fn)) return "600";
    if (/(?:medium|-w4\b)/i.test(fn)) return "500";
    if (/(?:light|thin|ultralight|-w[12]\b)/i.test(fn)) return "300";
    return "";
  }

  function resolveCssFamilyStack(fontName) {
    const raw = String(fontName || "").trim();
    const fallback = isMonoFont(raw)
      ? MONO_FONT_STACK
      : isSerifFont(raw)
      ? SERIF_FONT_STACK
      : isRoundedFont(raw)
      ? ROUNDED_FONT_STACK
      : SANS_FONT_STACK;
    if (!raw) return fallback;

    for (const [pattern, cssName] of POSTSCRIPT_FAMILY_MAP) {
      if (pattern.test(raw)) return `${cssName}, ${fallback}`;
    }
    const baseName = raw.replace(
      /[-_](?:Regular|Bold|Italic|Oblique|Medium|Light|Semibold|W\d+).*$/i,
      "",
    )
      .replace(/PS(?:MT|BoldMT|ItalicMT)?$/i, "")
      .replace(/[^A-Za-z0-9\s\-_]/g, "")
      .trim();
    return baseName ? `"${baseName}", ${fallback}` : fallback;
  }

  function buildFont(run) {
    const fontSize = Math.max(10, Number(run?.fontSize) || 22);
    const fn = String(run?.fontName || "");
    const isItalic = Boolean(run?.italic) || /(?:italic|oblique)/i.test(fn);
    const italic = isItalic ? "italic " : "";
    const weight = resolveFontWeight(run);
    const weightPrefix = weight ? `${weight} ` : "";
    const family = resolveCssFamilyStack(fn);
    return `${italic}${weightPrefix}${fontSize}px ${family}`;
  }

  function toCanvasRadians(angleDegrees) {
    return (-(Number(angleDegrees) || 0) * Math.PI) / 180;
  }

  function resolveReadableColor(rawColor, hasBackground = false) {
    const color = String(rawColor || "#000000");
    if (hasBackground) return color;
    const m = color.match(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
    );
    if (!m) return color;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    // 白背景上で極端に淡く読みづらい文字色のみ視認可能な濃さへ補正する
    if (luminance > 205) {
      const scale = 0.45;
      return `rgba(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${
        Math.round(b * scale)
      }, ${a})`;
    }
    return color;
  }

  function drawArrowHead(ctx, tipX, tipY, dirAngleRad, lineEnd, strokeColor, strokeWidth) {
    if (!lineEnd) return;
    const size = Math.max(13, (Number(strokeWidth) || 3) * 4.2);
    const halfWidth = size * 0.42;
    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.rotate(dirAngleRad);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-size, -halfWidth);
    ctx.lineTo(-size, halfWidth);
    ctx.closePath();
    ctx.fillStyle = strokeColor || "#000000";
    if (lineEnd.isFilled !== false) {
      ctx.fill();
    } else {
      ctx.strokeStyle = strokeColor || "#000000";
      ctx.lineWidth = Math.max(1.5, Number(strokeWidth) || 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function isPointInsideBox(px, py, box, margin = 1.5) {
    if (!box) return false;
    return (
      px >= box.x - margin &&
      px <= box.x + box.width + margin &&
      py >= box.y - margin &&
      py <= box.y + box.height + margin
    );
  }

  function getBoxCenter(box) {
    return box
      ? {
        x: Number(box.x || 0) + Number(box.width || 0) / 2,
        y: Number(box.y || 0) + Number(box.height || 0) / 2,
      }
      : null;
  }

  function recalibrateMovedHandle(p0Old, p1Old, p2Old, p0New, p2New) {
    const v1x = p2Old.x - p0Old.x;
    const v1y = p2Old.y - p0Old.y;
    const L1 = Math.hypot(v1x, v1y);
    const v2x = p2New.x - p0New.x;
    const v2y = p2New.y - p0New.y;
    const L2 = Math.hypot(v2x, v2y);
    if (L1 < 1e-3 || L2 < 1e-3) return p1Old;

    const u1x = v1x / L1;
    const u1y = v1y / L1;
    const n1x = -u1y;
    const n1y = u1x;
    const m1x = (p0Old.x + p2Old.x) / 2;
    const m1y = (p0Old.y + p2Old.y) / 2;
    const dx = p1Old.x - m1x;
    const dy = p1Old.y - m1y;
    const along = dx * u1x + dy * u1y;
    const perp = dx * n1x + dy * n1y;

    const u2x = v2x / L2;
    const u2y = v2y / L2;
    const n2x = -u2y;
    const n2y = u2x;
    const m2x = (p0New.x + p2New.x) / 2;
    const m2y = (p0New.y + p2New.y) / 2;
    const scaledAlong = (along / L1) * L2;
    return {
      x: m2x + scaledAlong * u2x + perp * n2x,
      y: m2y + scaledAlong * u2y + perp * n2y,
    };
  }

  function evaluatePolylineOrQuad(points, originX, originY, fromBounds = null, toBounds = null) {
    if (points.length === 3) {
      const p0Old = { x: originX + points[0].x, y: originY + points[0].y };
      const p1Old = { x: originX + points[1].x, y: originY + points[1].y };
      const p2Old = { x: originX + points[2].x, y: originY + points[2].y };

      const fromCenter = getBoxCenter(fromBounds);
      const toCenter = getBoxCenter(toBounds);
      const p0 = fromCenter && Math.hypot(fromCenter.x - p0Old.x, fromCenter.y - p0Old.y) > 5
        ? fromCenter
        : p0Old;
      const p2 = toCenter && Math.hypot(toCenter.x - p2Old.x, toCenter.y - p2Old.y) > 5
        ? toCenter
        : p2Old;
      const p1 = p0 !== p0Old || p2 !== p2Old
        ? recalibrateMovedHandle(p0Old, p1Old, p2Old, p0, p2)
        : p1Old;

      // Keynote の 3 点接続線では中央点 p1 が曲線上の t=0.5 通過点 B(0.5) を表すため、
      // 二次ベジェ制御点 C = 2*p1 - 0.5*(p0 + p2) へ変換して評価する
      const ctrl = {
        x: 2 * p1.x - 0.5 * (p0.x + p2.x),
        y: 2 * p1.y - 0.5 * (p0.y + p2.y),
      };
      return (t) => {
        const omt = 1 - t;
        return {
          x: omt * omt * p0.x + 2 * omt * t * ctrl.x + t * t * p2.x,
          y: omt * omt * p0.y + 2 * omt * t * ctrl.y + t * t * p2.y,
        };
      };
    }
    const abs = points.map((p) => ({ x: originX + p.x, y: originY + p.y }));
    const first = abs[0];
    const last = abs[abs.length - 1];
    return (t) => ({
      x: first.x + (last.x - first.x) * t,
      y: first.y + (last.y - first.y) * t,
    });
  }

  function drawConnectionItem(ctx, item) {
    const pts = item.pathInfo?.elements?.flatMap((el) => el.points || []) || [];
    if (pts.length < 2) return;

    const style = item.shapeStyle || {};
    const strokeWidth = Math.max(1.5, Number(style.strokeWidth) || 3);
    const strokeColor = style.strokeColor || "#000000";
    const evalPt = evaluatePolylineOrQuad(pts, item.x, item.y, item.fromBounds, item.toBounds);

    const steps = 240;
    let startIdx = 0;
    if (item.fromBounds) {
      while (startIdx < steps) {
        const pt = evalPt(startIdx / steps);
        if (!isPointInsideBox(pt.x, pt.y, item.fromBounds, 1.5)) break;
        startIdx++;
      }
    }
    let endIdx = steps;
    if (item.toBounds) {
      while (endIdx > startIdx) {
        const pt = evalPt(endIdx / steps);
        if (!isPointInsideBox(pt.x, pt.y, item.toBounds, 1.5)) break;
        endIdx--;
      }
    }
    if (endIdx <= startIdx) {
      startIdx = 0;
      endIdx = steps;
    }

    const sampled = [];
    for (let i = startIdx; i <= endIdx; i++) {
      sampled.push(evalPt(i / steps));
    }
    if (sampled.length < 2) return;

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (style.dashPattern?.length) {
      ctx.setLineDash(style.dashPattern);
    }
    ctx.beginPath();
    ctx.moveTo(sampled[0].x, sampled[0].y);
    for (let i = 1; i < sampled.length; i++) {
      ctx.lineTo(sampled[i].x, sampled[i].y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    if (style.tailLineEnd) {
      const p0 = sampled[0];
      const pNext = sampled[Math.min(5, sampled.length - 1)];
      const angle = Math.atan2(p0.y - pNext.y, p0.x - pNext.x);
      drawArrowHead(ctx, p0.x, p0.y, angle, style.tailLineEnd, strokeColor, strokeWidth);
    }
    if (style.headLineEnd) {
      const pEnd = sampled[sampled.length - 1];
      const pPrev = sampled[Math.max(0, sampled.length - 6)];
      const angle = Math.atan2(pEnd.y - pPrev.y, pEnd.x - pPrev.x);
      drawArrowHead(ctx, pEnd.x, pEnd.y, angle, style.headLineEnd, strokeColor, strokeWidth);
    }
    ctx.restore();
  }

  function drawShapeItem(ctx, item) {
    const x = Number(item.x) || 0;
    const y = Number(item.y) || 0;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    if (Math.abs(w) <= 0 && Math.abs(h) <= 0) return;

    const style = item.shapeStyle || {};
    const strokeWidth = Number(style.strokeWidth) || 0;
    const strokeColor = style.strokeColor;
    const fillColor = style.fillColor;

    ctx.save();
    if (Number.isFinite(style.opacity) && style.opacity < 1) {
      ctx.globalAlpha = style.opacity;
    }
    if (item.angle) {
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.translate(cx, cy);
      ctx.rotate(toCanvasRadians(item.angle));
      ctx.translate(-cx, -cy);
    }

    if (item.isLine || w === 0 || h === 0) {
      if (strokeWidth > 0 && strokeColor) {
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = strokeWidth;
        ctx.lineCap = "butt";
        if (style.dashPattern?.length) ctx.setLineDash(style.dashPattern);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
        ctx.setLineDash([]);

        const forwardAngle = Math.atan2(h, w);
        if (style.tailLineEnd) {
          drawArrowHead(
            ctx,
            x,
            y,
            forwardAngle + Math.PI,
            style.tailLineEnd,
            strokeColor,
            strokeWidth,
          );
        }
        if (style.headLineEnd) {
          drawArrowHead(
            ctx,
            x + w,
            y + h,
            forwardAngle,
            style.headLineEnd,
            strokeColor,
            strokeWidth,
          );
        }
      }
      ctx.restore();
      return;
    }

    const absW = Math.abs(w);
    const absH = Math.abs(h);
    const rx = w >= 0 ? x : x + w;
    const ry = h >= 0 ? y : y + h;

    ctx.beginPath();
    ctx.rect(rx, ry, absW, absH);
    if (fillColor) {
      ctx.fillStyle = fillColor;
      ctx.fill();
    }
    if (strokeWidth > 0 && strokeColor) {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = strokeWidth;
      if (style.dashPattern?.length) ctx.setLineDash(style.dashPattern);
      ctx.stroke();
    }
    ctx.restore();
  }

  function measureFontMetrics(ctx, font, fontSize, hasCjk = true) {
    const prevBaseline = ctx.textBaseline;
    const sample = hasCjk ? "あMg" : "Mg";
    ctx.font = font;

    ctx.textBaseline = "top";
    const mTop = ctx.measureText(sample);

    ctx.textBaseline = "alphabetic";
    const mAlpha = ctx.measureText(sample);
    ctx.textBaseline = prevBaseline;

    const topToAlpha = Number.isFinite(mTop?.alphabeticBaseline) && mTop.alphabeticBaseline < 0
      ? -mTop.alphabeticBaseline
      : null;
    const rawAscent = topToAlpha ?? (
      Number.isFinite(mAlpha?.fontBoundingBoxAscent) && mAlpha.fontBoundingBoxAscent > 0
        ? Math.min(mAlpha.fontBoundingBoxAscent, fontSize * 0.9)
        : Number.isFinite(mAlpha?.actualBoundingBoxAscent) && mAlpha.actualBoundingBoxAscent > 0
        ? mAlpha.actualBoundingBoxAscent
        : fontSize * 0.85
    );
    const ascent = Math.max(fontSize * 0.7, Math.min(fontSize * 0.92, rawAscent));
    const descent =
      Number.isFinite(mAlpha?.fontBoundingBoxDescent) && mAlpha.fontBoundingBoxDescent >= 0
        ? Math.min(mAlpha.fontBoundingBoxDescent, fontSize * 0.3)
        : Number.isFinite(mAlpha?.actualBoundingBoxDescent) && mAlpha.actualBoundingBoxDescent >= 0
        ? mAlpha.actualBoundingBoxDescent
        : fontSize * 0.15;

    const actAsc = Number.isFinite(mAlpha?.actualBoundingBoxAscent) &&
        mAlpha.actualBoundingBoxAscent > 0
      ? mAlpha.actualBoundingBoxAscent
      : ascent;
    const actDesc = Number.isFinite(mAlpha?.actualBoundingBoxDescent) &&
        mAlpha.actualBoundingBoxDescent >= 0
      ? mAlpha.actualBoundingBoxDescent
      : descent;
    return {
      ascent,
      descent,
      actualRatio: fontSize > 0 ? (actAsc + actDesc) / fontSize : 1.0,
    };
  }

  function collectCharEntries(ctx, font, text, totalWidth, charCache) {
    const chars = Array.from(String(text || ""));
    if (chars.length === 0) return [];
    ctx.font = font;
    const rawWidths = chars.map((ch) => {
      const key = `${font}\0${ch}`;
      let w = charCache.get(key);
      if (w === undefined) {
        w = Number(ctx.measureText(ch).width) || 0;
        charCache.set(key, w);
      }
      return w;
    });
    const rawSum = rawWidths.reduce((s, w) => s + w, 0);
    const scale = rawSum > 0 && totalWidth > 0 ? totalWidth / rawSum : 1;
    return chars.map((ch, idx) => ({ ch, width: rawWidths[idx] * scale }));
  }

  function drawTableItem(ctx, table, textLines = null, charCache = new Map()) {
    const rows = table.rows || [];
    if (rows.length === 0) return;

    ctx.save();
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    const totalW = table.width || 640;
    const colWidths = table.columnWidths?.length === colCount
      ? table.columnWidths
      : Array(colCount).fill(totalW / colCount);
    const defaultRowH = table.height ? table.height / rows.length : 36;
    const rowHeights = table.rowHeights?.length === rows.length
      ? table.rowHeights
      : Array(rows.length).fill(defaultRowH);

    const fontSize = table.fontSize || 24;

    let curY = table.y;
    for (let r = 0; r < rows.length; r++) {
      const rh = rowHeights[r] || defaultRowH;
      let curX = table.x;
      for (let c = 0; c < colCount; c++) {
        const cw = colWidths[c] || totalW / colCount;
        const isHeader = r < (table.headerRows || 0) || c < (table.headerColumns || 0);
        const isZebra = !isHeader && r % 2 === 1;
        ctx.fillStyle = isHeader ? "#e2e8f0" : isZebra ? "#e5e7eb" : "#ffffff";
        ctx.fillRect(curX, curY, cw, rh);
        ctx.strokeStyle = table.borderColor || "#334155";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(curX, curY, cw, rh);

        const rawCell = rows[r]?.[c];
        const cellText = String(
          typeof rawCell === "object" && rawCell !== null ? rawCell.text || "" : rawCell || "",
        ).replace(/\uFFFC/g, "").trim();
        if (cellText) {
          const cellFont = `${isHeader ? "600 " : ""}${fontSize}px ${SANS_FONT_STACK}`;
          const metrics = measureFontMetrics(ctx, cellFont, fontSize);
          const baselineY = curY + (rh + metrics.ascent - metrics.descent) / 2;
          ctx.fillStyle = "#0f172a";
          ctx.font = cellFont;
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          const maxCellW = Math.max(8, cw - 16);
          ctx.fillText(cellText, curX + cw / 2, baselineY, maxCellW);
          if (textLines) {
            const measuredW = Number(ctx.measureText(cellText).width) || 0;
            const drawnW = Math.min(measuredW, maxCellW);
            const cellX = curX + (cw - drawnW) / 2;
            textLines.push({
              x: cellX,
              y: baselineY,
              fontSize,
              runs: [{
                text: cellText,
                fontSize,
                isMono: false,
                width: drawnW,
                chars: collectCharEntries(ctx, cellFont, cellText, drawnW, charCache),
              }],
            });
          }
        }
        curX += cw;
      }
      curY += rh;
    }
    ctx.restore();
  }

  /**
   * ラン配列を折り返して描画行リストへ変換する
   */
  function wrapStyledParagraph(ctx, para, maxWidth, fallbackFontSize = 24) {
    const runs = para.runs || [];
    const defaultFs = Math.max(10, Number(para.fontSize) || Number(fallbackFontSize) || 24);
    if (runs.length === 0) {
      return [{ runs: [], width: 0, maxFontSize: defaultFs, lineIndexInPara: 0 }];
    }

    const firstLineIndent = Math.max(0, Number(para.firstLineIndent) || 0);
    const leftIndent = Math.max(0, Number(para.leftIndent) || 0);
    const rightIndent = Math.max(0, Number(para.rightIndent) || 0);
    const lineMaxWidth = (lineIdx) => {
      const indent = lineIdx === 0 ? firstLineIndent : leftIndent;
      return Math.max(20, maxWidth - indent - rightIndent);
    };

    const lines = [];
    let currentLineRuns = [];
    let currentLineWidth = 0;
    let currentMaxFs = 0;

    const pushCurrentLine = () => {
      lines.push({
        runs: currentLineRuns,
        width: currentLineWidth,
        maxFontSize: currentMaxFs || defaultFs,
        lineIndexInPara: lines.length,
      });
      currentLineRuns = [];
      currentLineWidth = 0;
      currentMaxFs = 0;
    };

    for (const run of runs) {
      const font = buildFont(run);
      ctx.font = font;
      const runFs = Math.max(10, Number(run.fontSize) || defaultFs);
      let segment = "";

      for (const ch of String(run.text || "")) {
        if (ch === "\u2028" || ch === "\r") {
          if (segment) {
            const w = ctx.measureText(segment).width;
            currentLineRuns.push({ ...run, text: segment, font, width: w });
            currentLineWidth += w;
            currentMaxFs = Math.max(currentMaxFs, runFs);
            segment = "";
          }
          pushCurrentLine();
          continue;
        }
        const nextSeg = segment + ch;
        const segW = ctx.measureText(nextSeg).width;
        if (
          (currentLineWidth + segW) > lineMaxWidth(lines.length) &&
          (currentLineRuns.length > 0 || segment.length > 0)
        ) {
          if (segment) {
            const w = ctx.measureText(segment).width;
            currentLineRuns.push({ ...run, text: segment, font, width: w });
            currentLineWidth += w;
            currentMaxFs = Math.max(currentMaxFs, runFs);
          }
          pushCurrentLine();
          segment = ch === " " && currentLineRuns.length === 0 ? "" : ch;
        } else {
          segment = nextSeg;
        }
      }

      if (segment) {
        const w = ctx.measureText(segment).width;
        currentLineRuns.push({ ...run, text: segment, font, width: w });
        currentLineWidth += w;
        currentMaxFs = Math.max(currentMaxFs, runFs);
      }
    }

    if (currentLineRuns.length > 0 || lines.length === 0) {
      pushCurrentLine();
    }
    return lines;
  }

  function resolveLineSpacingMetrics(ctx, para, line, fallbackFontSize) {
    const runs = line.runs || [];
    const lineText = runs.map((r) => r.text || "").join("");
    const hasCjk = hasCjkChars(lineText);
    const hasMono = runs.length > 0
      ? runs.some((r) => isMonoFont(r?.fontName))
      : isMonoFont(para.fontName);
    const hasCjkFont = runs.length > 0
      ? runs.some((r) => isCjkFont(r?.fontName))
      : isCjkFont(para.fontName);
    const maxFs = Math.max(
      10,
      Number(line.maxFontSize) || Number(para.fontSize) || fallbackFontSize,
    );

    let lineAscent = 0;
    let lineDescent = 0;
    for (const run of runs) {
      if (!run.text) continue;
      const fs = Math.max(10, Number(run.fontSize) || maxFs);
      const m = measureFontMetrics(ctx, run.font, fs, hasCjk || hasCjkFont);
      lineAscent = Math.max(lineAscent, m.ascent);
      lineDescent = Math.max(lineDescent, m.descent);
    }
    if (lineAscent <= 0) {
      const fallbackFont = runs[0]?.font ||
        buildFont({ fontSize: maxFs, fontName: para.fontName });
      const m = measureFontMetrics(ctx, fallbackFont, maxFs, hasCjk || hasCjkFont);
      lineAscent = m.ascent > 0 ? m.ascent : maxFs * 0.85;
      lineDescent = m.descent >= 0 ? m.descent : maxFs * 0.15;
    }

    // CoreText / NSLayoutManager の基本行ボックス高さ (ascent + descent) と非スケール leading
    const minBaseRatio = hasMono ? 1.19 : hasCjkFont ? 1.0 : 1.18;
    const baseAscDesc = Math.max(lineAscent + lineDescent, maxFs * minBaseRatio);
    const leadingPx = hasCjkFont
      ? maxFs * 0.5
      : hasCjk
      ? Math.max(0, maxFs * 0.5 - Math.max(0, lineDescent - maxFs * 0.12))
      : 0;

    const ls = para.lineSpacing;
    const mode = Number.isFinite(ls?.mode) ? Number(ls.mode) : 0;
    const rawAmt = Number.isFinite(ls?.amount)
      ? Number(ls.amount)
      : Number.isFinite(para.lineHeight) && Number(para.lineHeight) > 0
      ? Number(para.lineHeight)
      : 1.2;

    const naturalH = baseAscDesc + leadingPx;
    let lineHeightPx = naturalH;
    let extraAboveBaseline = 0;

    if (mode === 1) {
      lineHeightPx = Math.max(naturalH, rawAmt);
      extraAboveBaseline = Math.max(0, lineHeightPx - naturalH);
    } else if (mode === 2) {
      lineHeightPx = rawAmt > 0 ? rawAmt : naturalH;
      extraAboveBaseline = lineHeightPx - naturalH;
    } else if (mode === 3) {
      lineHeightPx = rawAmt > 0 ? Math.min(naturalH, rawAmt) : naturalH;
      extraAboveBaseline = lineHeightPx - naturalH;
    } else if (mode === 4) {
      lineHeightPx = naturalH + Math.max(0, rawAmt);
      extraAboveBaseline = 0;
    } else {
      const mult = rawAmt > 0 ? rawAmt : 1.0;
      const scaledBase = baseAscDesc * mult;
      extraAboveBaseline = scaledBase - baseAscDesc;
      lineHeightPx = Math.max(maxFs * 0.5, scaledBase + leadingPx);
    }

    return {
      hasCjk,
      lineAscent,
      lineDescent,
      extraAboveBaseline,
      lineHeightPx,
    };
  }

  function measureUnwrappedLineWidth(ctx, para) {
    let total = 0;
    for (const run of para.runs || []) {
      ctx.font = buildFont(run);
      total += ctx.measureText(String(run.text || "")).width;
    }
    return total;
  }

  function drawRichTextItem(ctx, block, sceneW, _sceneH, textLines = null, charCache = new Map()) {
    const pad = block.padding || { top: 4, right: 4, bottom: 4, left: 4 };
    const align = block.align || "left";
    const blockFallbackFs = Math.max(10, Number(block.fontSize) || 24);
    const paragraphs = block.paragraphs?.length ? block.paragraphs : [{
      align,
      lineHeight: block.lineHeight || 1.25,
      lineSpacing: block.lineSpacing || null,
      spaceBefore: 0,
      spaceAfter: 0,
      fontSize: blockFallbackFs,
      runs: [{
        text: String(block.plainText || block.text || ""),
        fontSize: blockFallbackFs,
        color: block.color || "#000000",
        bold: block.bold,
        italic: block.italic,
      }],
    }];

    const boxLeft = Number(block.resolvedX ?? block.x) || 0;
    const boxTop = Number(block.resolvedY ?? block.y) || 0;
    const rawW = Number(block.width) || 200;
    const rawH = Number(block.height) || 48;
    const isAutoWidthBox = Number(block.geomWidth || 0) === 0;
    const hasExplicitHeight = Number(block.geomHeight || 0) > 0 || Boolean(block.hasExplicitBox);

    // geomWidth===0 は Keynote の「幅自動フィット」テキストボックスのため、
    // naturalWidth ではなくスライド余白端までを最大折り返し幅にして不要な途中改行を防ぐ
    let wrapWidth = Math.max(20, rawW - pad.left - pad.right);
    if (isAutoWidthBox) {
      if (align === "left") {
        wrapWidth = Math.max(80, sceneW - block.x - pad.left - pad.right - 8);
      } else if (align === "center") {
        const halfSpan = Math.max(80, Math.min(block.x, sceneW - block.x));
        wrapWidth = Math.min(sceneW - 32, halfSpan * 2);
      } else {
        wrapWidth = Math.max(80, block.x - 16);
      }
    }

    // スライド上部の1行見出しは右上ページ番号と重ならないよう幅・倍率を調整する
    const isHeaderTitle = !String(block.plainText || "").includes("\n") &&
      boxTop < 90 &&
      align === "left" &&
      wrapWidth > 400;
    let headerScale = 1;
    if (isHeaderTitle && paragraphs.length === 1) {
      const headerLimit = Math.max(400, sceneW - block.x - pad.left - 64);
      wrapWidth = Math.min(wrapWidth, headerLimit);
      const unwrappedW = measureUnwrappedLineWidth(ctx, paragraphs[0]);
      if (unwrappedW > wrapWidth) {
        headerScale = Math.max(0.88, (wrapWidth - 4) / unwrappedW);
      }
    }

    const wrappedLines = [];
    let yOffset = 0;
    let prevParaSpaceAfter = 0;
    let firstParaSeen = false;

    for (const para of paragraphs) {
      const scaledPara = headerScale < 1
        ? {
          ...para,
          fontSize: Math.max(
            12,
            Math.round((Number(para.fontSize) || blockFallbackFs) * headerScale),
          ),
          runs: (para.runs || []).map((r) => ({
            ...r,
            fontSize: Math.max(12, Math.round((Number(r.fontSize) || 24) * headerScale)),
          })),
        }
        : para;
      if (firstParaSeen) {
        const paraGap = Math.max(prevParaSpaceAfter, Math.max(0, Number(para.spaceBefore) || 0));
        yOffset += paraGap;
      }
      firstParaSeen = true;
      prevParaSpaceAfter = Math.max(0, Number(para.spaceAfter) || 0);

      const lines = wrapStyledParagraph(ctx, scaledPara, wrapWidth, blockFallbackFs);
      const firstIndent = Math.max(0, Number(para.firstLineIndent) || 0);
      const leftIndent = Math.max(0, Number(para.leftIndent) || 0);
      const rightIndent = Math.max(0, Number(para.rightIndent) || 0);
      for (const line of lines) {
        const metrics = resolveLineSpacingMetrics(ctx, scaledPara, line, blockFallbackFs);
        wrappedLines.push({
          ...line,
          ...metrics,
          yOffset,
          align: para.align || align,
          indentLeft: line.lineIndexInPara === 0 ? firstIndent : leftIndent,
          indentRight: rightIndent,
        });
        yOffset += metrics.lineHeightPx;
      }
    }

    if (wrappedLines.length === 0) return;

    const firstLine = wrappedLines[0];
    const lastLine = wrappedLines[wrappedLines.length - 1];
    const inkTopOffset = firstLine.extraAboveBaseline;
    const inkBottom = lastLine.yOffset + lastLine.extraAboveBaseline + lastLine.lineAscent +
      lastLine.lineDescent;
    const inkHeight = Math.max(0, inkBottom - inkTopOffset);
    const maxLineW = Math.max(0, ...wrappedLines.map((l) => l.width));
    const effectiveW = isAutoWidthBox ? maxLineW + pad.left + pad.right : rawW;
    const effectiveLeft = isAutoWidthBox && align === "center"
      ? block.x - effectiveW / 2
      : isAutoWidthBox && align === "right"
      ? block.x - effectiveW
      : isAutoWidthBox
      ? block.x
      : boxLeft;

    let startY = boxTop + pad.top;
    if (hasExplicitHeight) {
      const contentH = Math.max(0, rawH - pad.top - pad.bottom);
      if (block.verticalAlign === "middle") {
        startY = boxTop + pad.top + Math.max(0, (contentH - inkHeight) / 2) - inkTopOffset;
      } else if (block.verticalAlign === "bottom") {
        startY = boxTop + pad.top + Math.max(0, contentH - inkBottom);
      }
    } else if (block.verticalAlign === "middle") {
      startY = block.y - inkHeight / 2 - inkTopOffset;
    } else if (block.verticalAlign === "bottom") {
      startY = block.y - pad.bottom - inkBottom;
    }

    ctx.save();
    if (block.angle) {
      const cx = (isAutoWidthBox ? effectiveLeft : boxLeft) +
        (isAutoWidthBox ? effectiveW : rawW) / 2;
      const cy = boxTop + rawH / 2;
      ctx.translate(cx, cy);
      ctx.rotate(toCanvasRadians(block.angle));
      ctx.translate(-cx, -cy);
    }
    if (block.hasExplicitBox) {
      ctx.beginPath();
      ctx.rect(boxLeft, boxTop, rawW, rawH);
      ctx.clip();
    }

    // 自動幅/自動高さテキストボックス自体の背景塗り/枠線 (薄紫・薄緑ラベル等) を文字実寸に合わせて描画
    if (block.boxShapeStyle) {
      const bs = block.boxShapeStyle;
      const boxW = isAutoWidthBox ? effectiveW : rawW;
      const boxH = Number(block.geomHeight) === 0
        ? inkHeight + pad.top + pad.bottom
        : Math.max(Number(block.naturalHeight) || 0, inkHeight + pad.top + pad.bottom);
      const shapeTop = !hasExplicitHeight && block.verticalAlign === "middle"
        ? block.y - boxH / 2
        : !hasExplicitHeight && block.verticalAlign === "bottom"
        ? block.y - boxH
        : startY - pad.top;
      if (bs.fillColor) {
        ctx.fillStyle = bs.fillColor;
        ctx.fillRect(effectiveLeft, shapeTop, boxW, boxH);
      }
      if (Number(bs.strokeWidth) > 0 && bs.strokeColor) {
        ctx.strokeStyle = bs.strokeColor;
        ctx.lineWidth = Number(bs.strokeWidth);
        ctx.strokeRect(effectiveLeft, shapeTop, boxW, boxH);
      }
    }

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    for (const line of wrappedLines) {
      const curY = startY + line.yOffset;
      const lineAlign = line.align || align;
      const contentLeft = effectiveLeft + pad.left + (line.indentLeft || 0);
      const contentW = Math.max(
        20,
        effectiveW - pad.left - pad.right - (line.indentLeft || 0) - (line.indentRight || 0),
      );
      let curX = contentLeft;
      if (lineAlign === "center") {
        curX = contentLeft + (contentW - line.width) / 2;
      } else if (lineAlign === "right") {
        curX = contentLeft + contentW - line.width;
      }

      const lineStartX = curX;
      const pdfRuns = [];
      const { lineAscent, lineDescent, extraAboveBaseline } = line;
      const baselineY = curY + lineAscent + extraAboveBaseline;

      for (const run of line.runs) {
        if (!run.text) continue;
        if (run.backgroundColor) {
          ctx.fillStyle = run.backgroundColor;
          ctx.fillRect(
            curX,
            baselineY - lineAscent,
            run.width + 1,
            Math.max(line.maxFontSize * 1.15, lineAscent + lineDescent),
          );
        }
        ctx.font = run.font;
        const fillColor = resolveReadableColor(run.color, Boolean(run.backgroundColor));
        ctx.fillStyle = fillColor;
        ctx.fillText(run.text, curX, baselineY);

        const fs = Math.max(10, Number(run.fontSize) || 20);
        if (textLines && run.text.length > 0) {
          pdfRuns.push({
            text: run.text,
            fontSize: fs,
            isMono: isMonoFont(run.fontName),
            width: run.width,
            chars: collectCharEntries(ctx, run.font, run.text, run.width, charCache),
          });
        }

        if (run.underline) {
          ctx.strokeStyle = fillColor;
          ctx.lineWidth = Math.max(1, fs * 0.06);
          ctx.beginPath();
          ctx.moveTo(curX, baselineY + Math.max(2, lineDescent * 0.45));
          ctx.lineTo(curX + run.width, baselineY + Math.max(2, lineDescent * 0.45));
          ctx.stroke();
        }
        if (run.strikethru) {
          ctx.strokeStyle = fillColor;
          ctx.lineWidth = Math.max(1.5, fs * 0.07);
          ctx.beginPath();
          ctx.moveTo(curX, baselineY - lineAscent * 0.36);
          ctx.lineTo(curX + run.width, baselineY - lineAscent * 0.36);
          ctx.stroke();
        }
        curX += run.width;
      }

      if (textLines && pdfRuns.some((r) => r.text.trim().length > 0)) {
        textLines.push({
          x: lineStartX,
          y: baselineY,
          fontSize: pdfRuns[0].fontSize,
          runs: pdfRuns,
        });
      }
    }
    ctx.restore();
  }

  class CanvasRenderer {
    /**
     * 抽出済みシーン群をマルチページ PDF バイト列へ描画する
     * @param {{ scenes: Array<object> }} doc
     * @param {{ keyBytes?: Uint8Array, maxRenderWidth?: number, jpegQuality?: number }} [options]
     * @returns {Promise<{ ok: boolean, pdfBytes?: Uint8Array, pageCount?: number, reason?: string }>}
     */
    static async renderDocumentToPdf(doc, options = {}) {
      const PdfBuilder = root.PdfBuilder || globalThis.ManabaExt?.PdfBuilder;
      if (!PdfBuilder) {
        return { ok: false, reason: "pdf_builder_unavailable" };
      }

      const scenes = doc?.scenes || [];
      if (scenes.length === 0) {
        return { ok: false, reason: "no_slides_decoded" };
      }

      const ZipReaderClass = root.ZipReader || globalThis.ManabaExt?.ZipReader;
      let zipReader = null;
      if (options.keyBytes && ZipReaderClass) {
        try {
          zipReader = new ZipReaderClass(options.keyBytes);
        } catch {
          zipReader = null;
        }
      }

      const maxRenderWidth = options.maxRenderWidth || DEFAULT_MAX_RENDER_WIDTH;
      const jpegQuality = options.jpegQuality || DEFAULT_JPEG_QUALITY;
      const pages = [];

      for (const scene of scenes) {
        const sceneW = Math.max(320, Number(scene.width) || 1920);
        const sceneH = Math.max(240, Number(scene.height) || 1080);
        const scale = Math.min(1, maxRenderWidth / sceneW);
        const pixelWidth = Math.max(1, Math.round(sceneW * scale));
        const pixelHeight = Math.max(1, Math.round(sceneH * scale));

        const rendered = await CanvasRenderer.#renderScene(
          scene,
          sceneW,
          sceneH,
          scale,
          pixelWidth,
          pixelHeight,
          zipReader,
          jpegQuality,
        );
        if (!rendered.ok) return rendered;
        pages.push(rendered.page);
      }

      const pdfBytes = PdfBuilder.buildFromJpegPages(pages);
      return {
        ok: true,
        pdfBytes,
        pageCount: pages.length,
      };
    }

    static async #renderScene(
      scene,
      sceneW,
      sceneH,
      scale,
      pixelWidth,
      pixelHeight,
      zipReader,
      jpegQuality,
    ) {
      const candidates = [];
      if (typeof OffscreenCanvas === "function") {
        candidates.push(() => {
          const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
          return { canvas, ctx: canvas.getContext("2d") };
        });
      }
      if (typeof document !== "undefined") {
        candidates.push(() => {
          const canvas = document.createElement("canvas");
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
          return { canvas, ctx: canvas.getContext("2d") };
        });
      }
      if (candidates.length === 0) {
        return { ok: false, reason: "canvas_unavailable" };
      }

      let lastErr = null;
      for (const makeCanvas of candidates) {
        try {
          const { canvas, ctx } = makeCanvas();
          if (!canvas || !ctx) continue;

          ctx.save();
          ctx.scale(scale, scale);
          const textLines = await CanvasRenderer.#drawScene(ctx, scene, sceneW, sceneH, zipReader);
          ctx.restore();

          const jpegBytes = await CanvasRenderer.#encodeJpeg(canvas, jpegQuality);
          return {
            ok: true,
            page: {
              jpegBytes,
              pixelWidth,
              pixelHeight,
              pageWidthPt: sceneW * 0.5,
              pageHeightPt: sceneH * 0.5,
              sceneWidth: sceneW,
              sceneHeight: sceneH,
              textLines,
            },
          };
        } catch (err) {
          lastErr = err;
        }
      }

      return {
        ok: false,
        reason: lastErr
          ? `canvas_render_failed:${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
          : "canvas_unavailable",
      };
    }

    static async #drawScene(ctx, scene, sceneW, sceneH, zipReader) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, sceneW, sceneH);

      const textLines = [];
      const charCache = new Map();
      const items = [...(scene.items || [])].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
      for (const item of items) {
        try {
          if (item.kind === "image") {
            await CanvasRenderer.#drawImage(ctx, item, zipReader);
          } else if (item.kind === "chart") {
            CanvasRenderer.#drawChart(ctx, item);
          } else if (item.kind === "table") {
            drawTableItem(ctx, item, textLines, charCache);
          } else if (item.kind === "connection") {
            drawConnectionItem(ctx, item);
          } else if (item.kind === "shape") {
            drawShapeItem(ctx, item);
          } else if (item.kind === "text") {
            drawRichTextItem(ctx, item, sceneW, sceneH, textLines, charCache);
          }
        } catch {
          // 個別要素のエラーでページ全体の描画を中断しない
        }
      }
      return textLines;
    }

    static async #drawImage(ctx, obj, zipReader) {
      const resolved = await CanvasRenderer.#resolveImageBytes(obj, zipReader);
      const x = Number(obj.x) || 0;
      const y = Number(obj.y) || 0;
      const w = Math.abs(Number(obj.width) || 0);
      const h = Math.abs(Number(obj.height) || 0);
      if (w <= 0 || h <= 0 || !resolved) return;

      const blob = new Blob([resolved.bytes], { type: resolved.mimeType });
      const bitmap = await CanvasRenderer.#decodeImageBitmap(blob);
      ctx.save();
      if (obj.angle) {
        const cx = x + w / 2;
        const cy = y + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(toCanvasRadians(obj.angle));
        ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
      } else {
        ctx.drawImage(bitmap, x, y, w, h);
      }
      ctx.restore();
      bitmap.close?.();
    }

    static async #resolveImageBytes(obj, zipReader) {
      if (!(obj?.bytes instanceof Uint8Array) || obj.bytes.length === 0) return null;
      const isPdf = obj.bytes.length >= 5 &&
        obj.bytes[0] === 0x25 &&
        obj.bytes[1] === 0x50 &&
        obj.bytes[2] === 0x44 &&
        obj.bytes[3] === 0x46;
      if (!isPdf) {
        return { bytes: obj.bytes, mimeType: obj.mimeType || "image/png" };
      }
      if (!zipReader) return null;
      const entries = zipReader.listEntries();
      const pdfEntry = entries.find((e) =>
        /\.pdf$/i.test(e.name) && e.uncompressedSize === obj.bytes.length
      );
      const match = pdfEntry?.name?.match(/pasted-image-(\d+)\.pdf$/i);
      if (match?.[1]) {
        const idNum = Number(match[1]);
        for (
          const cand of [
            `Data/pasted-image-small-${idNum + 1}.png`,
            `Data/pasted-image-small-${idNum}.png`,
          ]
        ) {
          const pngBytes = await zipReader.readEntry(cand);
          if (pngBytes?.length) return { bytes: pngBytes, mimeType: "image/png" };
        }
      }
      return null;
    }

    static async #decodeImageBitmap(blob) {
      if (typeof createImageBitmap === "function") {
        return await createImageBitmap(blob);
      }
      if (typeof document !== "undefined") {
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
          });
          return img;
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      throw new Error("Image decoding unavailable");
    }

    static #drawChart(ctx, obj) {
      const chart = obj.chart;
      if (!chart?.series?.length || !chart.categories?.length) return;
      ctx.save();
      const values = chart.series.flatMap((s) => s.values).filter(Number.isFinite);
      const maxVal = Math.max(25, Math.ceil(Math.max(...values, 0) / 25) * 25);
      const colors = ["#0b9fe8", "#58d52f", "#f5a623", "#9b59b6", "#ef4444", "#14b8a6"];

      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(obj.x, obj.y + obj.height);
      ctx.lineTo(obj.x + obj.width, obj.y + obj.height);
      ctx.stroke();

      const groupW = obj.width / chart.categories.length;
      const usableW = groupW * 0.8;
      const barW = usableW / chart.series.length;

      if (chart.type === "bar") {
        chart.categories.forEach((_c, cIdx) => {
          chart.series.forEach((series, sIdx) => {
            const val = Number(series.values[cIdx] || 0);
            const bh = Math.max(0, Math.min(obj.height, (val / maxVal) * obj.height));
            ctx.fillStyle = colors[sIdx % colors.length];
            ctx.fillRect(
              obj.x + cIdx * groupW + (groupW - usableW) / 2 + sIdx * barW,
              obj.y + obj.height - bh,
              Math.max(2, barW - 2),
              bh,
            );
          });
        });
      } else {
        chart.series.forEach((series, sIdx) => {
          ctx.strokeStyle = colors[sIdx % colors.length];
          ctx.lineWidth = 3;
          ctx.beginPath();
          series.values.forEach((val, idx) => {
            const px = obj.x + idx * groupW + groupW / 2;
            const py = obj.y + obj.height -
              Math.max(0, Math.min(obj.height, (Number(val || 0) / maxVal) * obj.height));
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        });
      }
      ctx.restore();
    }

    static async #encodeJpeg(canvas, quality) {
      if (typeof canvas.convertToBlob === "function") {
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (typeof canvas.toBlob === "function") {
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))),
            "image/jpeg",
            quality,
          );
        });
        return new Uint8Array(await blob.arrayBuffer());
      }
      if (typeof canvas.toDataURL === "function") {
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const comma = dataUrl.indexOf(",");
        if (comma >= 0) {
          const bin = atob(dataUrl.slice(comma + 1));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes;
        }
      }
      throw new Error("Canvas JPEG encoding is not supported");
    }
  }

  root.CanvasRenderer = CanvasRenderer;
})();
