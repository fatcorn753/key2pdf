// src/pptx_extractor.js — .pptx (OOXML) を既存の scene 形式へ変換する抽出器
// 出力座標系: 1pt = 2 scene 単位 (Keynote 抽出器と同じ 0.5 倍で PDF の pt になる)

(() => {
  const root = globalThis.Key2Pdf ?? (globalThis.Key2Pdf = {});

  const EMU_PER_UNIT = 6350; // 12700 EMU/pt ÷ 2 scene 単位/pt
  const UNITS_PER_PT = 2;
  const emu = (v) => (Number(v) || 0) / EMU_PER_UNIT;

  // ---------------------------------------------------------------- XML

  const ENTITY_MAP = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

  function decodeEntities(s) {
    if (!s.includes("&")) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, body) => {
      if (body[0] === "#") {
        const cp = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      return ENTITY_MAP[body] ?? m;
    });
  }

  /**
   * 最小限の XML パーサ。タグ名は名前空間接頭辞を除いたローカル名、属性は接頭辞付きのまま保持する
   * @param {string} xml
   * @returns {{ name: string, attrs: Record<string,string>, children: Array<object>, text: string }}
   */
  function parseXml(xml) {
    const rootNode = { name: "#root", attrs: {}, children: [], text: "" };
    const stack = [rootNode];
    const tokenRe =
      /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
    const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = tokenRe.exec(xml)) !== null) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) {
        top.text += m[1];
      } else if (m[3] !== undefined) {
        const local = m[3].includes(":") ? m[3].slice(m[3].indexOf(":") + 1) : m[3];
        if (m[2] === "/") {
          if (stack.length > 1) stack.pop();
          continue;
        }
        const attrs = {};
        let am;
        attrRe.lastIndex = 0;
        while ((am = attrRe.exec(m[4])) !== null) {
          attrs[am[1]] = decodeEntities(am[2] ?? am[3] ?? "");
        }
        const node = { name: local, attrs, children: [], text: "" };
        top.children.push(node);
        if (m[5] !== "/") stack.push(node);
      } else if (m[6] !== undefined) {
        top.text += decodeEntities(m[6]);
      }
    }
    return rootNode.children[0] || rootNode;
  }

  const kid = (n, name) => n?.children.find((c) => c.name === name) || null;
  const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
  const at = (n, name) => n?.attrs?.[name];

  // ---------------------------------------------------------------- 色

  const PRESET_COLORS = {
    black: "000000",
    white: "FFFFFF",
    red: "FF0000",
    green: "008000",
    blue: "0000FF",
    yellow: "FFFF00",
    gray: "808080",
  };

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
  }

  function hslToRgb(h, s, l) {
    if (s === 0) return [l * 255, l * 255, l * 255];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const f = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
  }

  /**
   * 色要素 (srgbClr / schemeClr / sysClr / prstClr) を rgba 文字列へ。変換子 (lumMod 等) も適用する
   * @param {object|null} node 色要素そのもの
   * @param {{ scheme: Record<string,string>, clrMap: Record<string,string> }} theme
   * @param {string} [phClr] fillRef 等から渡される置換色 (hex)
   * @returns {string|null}
   */
  function resolveColorNode(node, theme, phClr) {
    if (!node) return null;
    let hex = null;
    if (node.name === "srgbClr") hex = at(node, "val");
    else if (node.name === "sysClr") hex = at(node, "lastClr") || "000000";
    else if (node.name === "prstClr") hex = PRESET_COLORS[at(node, "val")] || "000000";
    else if (node.name === "schemeClr") {
      const val = at(node, "val");
      if (val === "phClr") hex = phClr || "000000";
      else {
        const mapped = theme.clrMap[val] || val;
        hex = theme.scheme[mapped] || theme.scheme[val] || "000000";
      }
    }
    if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    let r = parseInt(hex.slice(0, 2), 16);
    let g = parseInt(hex.slice(2, 4), 16);
    let b = parseInt(hex.slice(4, 6), 16);
    let alpha = 1;
    for (const mod of node.children) {
      const v = Number(at(mod, "val")) / 100000;
      if (!Number.isFinite(v)) continue;
      if (mod.name === "alpha") alpha = clamp01(v);
      else if (mod.name === "lumMod" || mod.name === "lumOff") {
        const [h, s, l] = rgbToHsl(r, g, b);
        const nl = mod.name === "lumMod" ? clamp01(l * v) : clamp01(l + v);
        [r, g, b] = hslToRgb(h, s, nl);
      } else if (mod.name === "satMod") {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, clamp01(s * v), l);
      } else if (mod.name === "tint") {
        r = r + (255 - r) * (1 - v);
        g = g + (255 - g) * (1 - v);
        b = b + (255 - b) * (1 - v);
      } else if (mod.name === "shade") {
        r *= v;
        g *= v;
        b *= v;
      }
    }
    const c = (x) => Math.max(0, Math.min(255, Math.round(x)));
    return alpha < 1
      ? `rgba(${c(r)},${c(g)},${c(b)},${alpha})`
      : `#${[r, g, b].map((x) => c(x).toString(16).padStart(2, "0")).join("")}`;
  }

  const COLOR_NAMES = new Set(["srgbClr", "schemeClr", "sysClr", "prstClr"]);
  const firstColorNode = (n) => n?.children.find((c) => COLOR_NAMES.has(c.name)) || null;

  /**
   * 塗り指定 (spPr / bgPr 等の子) から { fillColor, fillGradient, none } を得る
   */
  function resolveFill(parent, theme, phClr) {
    if (!parent) return undefined;
    for (const c of parent.children) {
      if (c.name === "noFill") return { fillColor: null, fillGradient: null };
      if (c.name === "solidFill") {
        return {
          fillColor: resolveColorNode(firstColorNode(c), theme, phClr),
          fillGradient: null,
        };
      }
      if (c.name === "gradFill") {
        const stops = kids(kid(c, "gsLst"), "gs").map((gs) => ({
          fraction: clamp01(Number(at(gs, "pos")) / 100000),
          color: resolveColorNode(firstColorNode(gs), theme, phClr) || "#000000",
        })).sort((a, b) => a.fraction - b.fraction);
        if (stops.length === 0) continue;
        const lin = kid(c, "lin");
        const path = kid(c, "path");
        // OOXML の角度は時計回り (0=左→右)。renderer は反時計回りのラジアン
        const angleDeg = Number(at(lin, "ang")) / 60000 || 0;
        return {
          fillColor: null,
          fillGradient: {
            type: path ? "radial" : "linear",
            angle: -(angleDeg * Math.PI) / 180,
            stops,
          },
        };
      }
    }
    return undefined;
  }

  // ---------------------------------------------------------------- パッケージ

  const decoder = new TextDecoder("utf-8");

  function dirname(path) {
    const i = path.lastIndexOf("/");
    return i < 0 ? "" : path.slice(0, i);
  }

  function resolvePath(base, target) {
    if (target.startsWith("/")) return target.slice(1);
    const parts = dirname(base).split("/").filter(Boolean);
    for (const seg of target.split("/")) {
      if (seg === "..") parts.pop();
      else if (seg && seg !== ".") parts.push(seg);
    }
    return parts.join("/");
  }

  class Package {
    constructor(zip) {
      this.zip = zip;
      this.xmlCache = new Map();
      this.relsCache = new Map();
    }

    async xml(path) {
      if (this.xmlCache.has(path)) return this.xmlCache.get(path);
      const bytes = await this.zip.readEntry(path);
      const node = bytes ? parseXml(decoder.decode(bytes)) : null;
      this.xmlCache.set(path, node);
      return node;
    }

    /** @returns {Promise<Map<string,{target:string,type:string}>>} Id → 解決済みパス */
    async rels(path) {
      if (this.relsCache.has(path)) return this.relsCache.get(path);
      const relsPath = `${dirname(path)}/_rels/${path.slice(path.lastIndexOf("/") + 1)}.rels`;
      const map = new Map();
      const node = await this.xml(relsPath);
      for (const r of kids(node, "Relationship")) {
        if (at(r, "TargetMode") === "External") continue;
        map.set(at(r, "Id"), {
          target: resolvePath(path, at(r, "Target") || ""),
          type: (at(r, "Type") || "").split("/").pop(),
        });
      }
      this.relsCache.set(path, map);
      return map;
    }

    async relOfType(path, type) {
      for (const r of (await this.rels(path)).values()) if (r.type === type) return r.target;
      return null;
    }
  }

  // ---------------------------------------------------------------- テーマ

  async function loadTheme(pkg, masterPath, masterNode) {
    const themePath = await pkg.relOfType(masterPath, "theme");
    const themeNode = themePath ? await pkg.xml(themePath) : null;
    const scheme = {};
    const clrScheme = kid(kid(themeNode, "themeElements"), "clrScheme");
    for (const c of clrScheme?.children || []) {
      const inner = c.children[0];
      scheme[c.name] = inner?.name === "sysClr"
        ? (at(inner, "lastClr") || "000000")
        : (at(inner, "val") || "000000");
    }
    const fontScheme = kid(kid(themeNode, "themeElements"), "fontScheme");
    const fonts = {
      majorLatin: at(kid(kid(fontScheme, "majorFont"), "latin"), "typeface"),
      majorEa: at(kid(kid(fontScheme, "majorFont"), "ea"), "typeface"),
      minorLatin: at(kid(kid(fontScheme, "minorFont"), "latin"), "typeface"),
      minorEa: at(kid(kid(fontScheme, "minorFont"), "ea"), "typeface"),
    };
    const clrMap = { ...(masterNode ? kid(masterNode, "clrMap")?.attrs : {}) };
    return { scheme, fonts, clrMap };
  }

  function resolveFontRef(typeface, fonts) {
    if (!typeface) return undefined;
    if (typeface === "+mj-lt") return fonts.majorLatin;
    if (typeface === "+mn-lt") return fonts.minorLatin;
    if (typeface === "+mj-ea") return fonts.majorEa;
    if (typeface === "+mn-ea") return fonts.minorEa;
    if (typeface.startsWith("+")) return undefined;
    return typeface;
  }

  // ---------------------------------------------------------------- 文字スタイル

  /** lvlNpPr / pPr / defRPr / rPr から必要な属性だけ抜き出した平らなオブジェクトへ */
  function readParaProps(pPr, theme) {
    const out = {};
    if (!pPr) return out;
    if (at(pPr, "algn")) {
      out.algn = { l: "left", ctr: "center", r: "right", just: "justify", dist: "justify" }[
        at(pPr, "algn")
      ] || "left";
    }
    if (at(pPr, "marL") !== undefined) out.marL = emu(at(pPr, "marL"));
    if (at(pPr, "indent") !== undefined) out.indent = emu(at(pPr, "indent"));
    const lnSpc = kid(pPr, "lnSpc");
    if (lnSpc) {
      const pct = kid(lnSpc, "spcPct");
      const pts = kid(lnSpc, "spcPts");
      if (pct) out.lnSpc = { pct: Number(at(pct, "val")) / 100000 };
      else if (pts) out.lnSpc = { pts: (Number(at(pts, "val")) / 100) * UNITS_PER_PT };
    }
    for (const [tag, key] of [["spcBef", "spcBef"], ["spcAft", "spcAft"]]) {
      const s = kid(pPr, tag);
      if (!s) continue;
      const pts = kid(s, "spcPts");
      const pct = kid(s, "spcPct");
      if (pts) out[key] = { pts: (Number(at(pts, "val")) / 100) * UNITS_PER_PT };
      else if (pct) out[key] = { pct: Number(at(pct, "val")) / 100000 };
    }
    if (kid(pPr, "buNone")) out.bu = { none: true };
    else if (kid(pPr, "buChar")) out.bu = { char: at(kid(pPr, "buChar"), "char") || "•" };
    else if (kid(pPr, "buAutoNum")) {
      out.bu = {
        auto: at(kid(pPr, "buAutoNum"), "type") || "arabicPeriod",
        startAt: Number(at(kid(pPr, "buAutoNum"), "startAt")) || 1,
      };
    }
    const def = kid(pPr, "defRPr");
    if (def) Object.assign(out, readRunProps(def, theme));
    return out;
  }

  function readRunProps(rPr, theme) {
    const out = {};
    if (!rPr) return out;
    if (at(rPr, "sz")) out.sz = (Number(at(rPr, "sz")) / 100) * UNITS_PER_PT;
    if (at(rPr, "b") !== undefined) out.b = at(rPr, "b") === "1" || at(rPr, "b") === "true";
    if (at(rPr, "i") !== undefined) out.i = at(rPr, "i") === "1" || at(rPr, "i") === "true";
    if (at(rPr, "u") !== undefined) out.u = at(rPr, "u") !== "none";
    if (at(rPr, "strike") !== undefined) out.strike = at(rPr, "strike") !== "noStrike";
    const fill = kid(rPr, "solidFill");
    if (fill) out.color = resolveColorNode(firstColorNode(fill), theme);
    const latin = resolveFontRef(at(kid(rPr, "latin"), "typeface"), theme.fonts);
    const ea = resolveFontRef(at(kid(rPr, "ea"), "typeface"), theme.fonts);
    if (latin) out.latin = latin;
    if (ea) out.ea = ea;
    return out;
  }

  function mergeProps(...layers) {
    const out = {};
    for (const l of layers) {
      if (!l) continue;
      for (const [k, v] of Object.entries(l)) if (v !== undefined) out[k] = v;
    }
    return out;
  }

  function lvlProps(lstStyle, level, theme) {
    return readParaProps(kid(lstStyle, `lvl${level + 1}pPr`), theme);
  }

  const CJK_RE = /[　-ヿ㐀-鿿豈-﫿＀-￯가-힯]/;

  function formatAutoNum(type, n) {
    if (/^alphaLc/.test(type)) return String.fromCharCode(96 + ((n - 1) % 26) + 1);
    if (/^alphaUc/.test(type)) return String.fromCharCode(64 + ((n - 1) % 26) + 1);
    const sfx = /ParenBoth/.test(type) ? ["(", ")"] : /ParenR/.test(type) ? ["", ")"] : ["", "."];
    return `${sfx[0]}${n}${sfx[1]}`;
  }

  // ---------------------------------------------------------------- 図形・テキスト構築

  function buildPathInfo(prst, w, h, adj) {
    switch (prst) {
      case "roundRect": {
        const a = Number(adj?.adj ?? 16667);
        return { scalarType: 0, scalarValue: (Math.min(w, h) * a) / 100000, naturalWidth: w };
      }
      case "ellipse": {
        const k = 0.5522847498;
        const rx = w / 2;
        const ry = h / 2;
        const P = (x, y) => ({ x, y });
        return {
          naturalWidth: w,
          naturalHeight: h,
          elements: [
            { type: 1, points: [P(w, ry)] },
            { type: 4, points: [P(w, ry + ry * k), P(rx + rx * k, h), P(rx, h)] },
            { type: 4, points: [P(rx - rx * k, h), P(0, ry + ry * k), P(0, ry)] },
            { type: 4, points: [P(0, ry - ry * k), P(rx - rx * k, 0), P(rx, 0)] },
            { type: 4, points: [P(rx + rx * k, 0), P(w, ry - ry * k), P(w, ry)] },
            { type: 5, points: [] },
          ],
        };
      }
      case "triangle": {
        const px = (Number(adj?.adj ?? 50000) / 100000) * w;
        return {
          naturalWidth: w,
          naturalHeight: h,
          elements: [
            { type: 1, points: [{ x: px, y: 0 }] },
            { type: 2, points: [{ x: w, y: h }] },
            { type: 2, points: [{ x: 0, y: h }] },
            { type: 5, points: [] },
          ],
        };
      }
      case "parallelogram": {
        const off = (Math.min(w, h) * Number(adj?.adj ?? 25000)) / 100000;
        return {
          naturalWidth: w,
          naturalHeight: h,
          elements: [
            { type: 1, points: [{ x: off, y: 0 }] },
            { type: 2, points: [{ x: w, y: 0 }] },
            { type: 2, points: [{ x: w - off, y: h }] },
            { type: 2, points: [{ x: 0, y: h }] },
            { type: 5, points: [] },
          ],
        };
      }
      case "diamond":
        return {
          naturalWidth: w,
          naturalHeight: h,
          elements: [
            { type: 1, points: [{ x: w / 2, y: 0 }] },
            { type: 2, points: [{ x: w, y: h / 2 }] },
            { type: 2, points: [{ x: w / 2, y: h }] },
            { type: 2, points: [{ x: 0, y: h / 2 }] },
            { type: 5, points: [] },
          ],
        };
      default:
        return null;
    }
  }

  /** a:custGeom の pathLst を renderer の pathInfo.elements へ変換する */
  function buildCustomPath(custGeom, w, h) {
    const elements = [];
    let natW = 0;
    let natH = 0;
    const pt = (n) => ({ x: Number(at(n, "x")) || 0, y: Number(at(n, "y")) || 0 });
    for (const path of kids(kid(custGeom, "pathLst"), "path")) {
      natW = Math.max(natW, Number(at(path, "w")) || 0);
      natH = Math.max(natH, Number(at(path, "h")) || 0);
      for (const c of path.children) {
        const pts = kids(c, "pt").map(pt);
        if (c.name === "moveTo" && pts[0]) elements.push({ type: 1, points: [pts[0]] });
        else if (c.name === "lnTo" && pts[0]) elements.push({ type: 2, points: [pts[0]] });
        else if (c.name === "quadBezTo" && pts.length >= 2) elements.push({ type: 3, points: pts });
        else if (c.name === "cubicBezTo" && pts.length >= 3) {
          elements.push({ type: 4, points: pts });
        } else if (c.name === "close") elements.push({ type: 5, points: [] });
      }
    }
    if (elements.length === 0) return null;
    return { naturalWidth: natW || w, naturalHeight: natH || h, elements };
  }

  const LINE_PRESETS = new Set(["line", "straightConnector1"]);

  function readGuides(avLst) {
    const adj = {};
    for (const gd of kids(avLst, "gd")) {
      const m = /val\s+(-?\d+)/.exec(at(gd, "fmla") || "");
      if (m) adj[at(gd, "name")] = Number(m[1]);
    }
    return adj;
  }

  /** a:ln から線スタイルを得る */
  function readLine(ln, theme, phClr) {
    if (!ln) return undefined;
    if (kid(ln, "noFill")) return { strokeWidth: 0, strokeColor: null };
    const fill = kid(ln, "solidFill");
    const out = {};
    if (at(ln, "w") !== undefined) out.strokeWidth = Number(at(ln, "w")) / EMU_PER_UNIT;
    if (fill) out.strokeColor = resolveColorNode(firstColorNode(fill), theme, phClr);
    const dash = at(kid(ln, "prstDash"), "val");
    if (dash && dash !== "solid") {
      const w = out.strokeWidth || 2;
      out.dashPattern = /^s?dot|sysDot/.test(dash) ? [w, w * 2] : [w * 4, w * 3];
    }
    const head = at(kid(ln, "headEnd"), "type");
    const tail = at(kid(ln, "tailEnd"), "type");
    if (head && head !== "none") out.tailLineEnd = "arrow";
    if (tail && tail !== "none") out.headLineEnd = "arrow";
    return out;
  }

  // ---------------------------------------------------------------- スライド展開

  const PH_FALLBACK = { ctrTitle: "title", subTitle: "body", obj: "body" };

  function phKey(ph) {
    if (!ph) return null;
    return { type: at(ph, "type") || "body", idx: at(ph, "idx") };
  }

  function findPlaceholder(tree, key) {
    if (!tree || !key) return null;
    const sps = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.name === "sp" || c.name === "pic") sps.push(c);
        else if (c.name === "grpSp") walk(c);
      }
    };
    walk(tree);
    const phOf = (sp) => kid(kid(kid(sp, "nvSpPr") || kid(sp, "nvPicPr"), "nvPr"), "ph");
    const idxMatch = key.idx !== undefined
      ? sps.find((sp) => at(phOf(sp), "idx") === key.idx)
      : null;
    if (idxMatch) return idxMatch;
    const norm = (t) => PH_FALLBACK[t] || t;
    return sps.find((sp) => {
      const ph = phOf(sp);
      return ph && norm(at(ph, "type") || "body") === norm(key.type);
    }) || null;
  }

  class SlideBuilder {
    constructor(pkg, ctx) {
      this.pkg = pkg;
      this.ctx = ctx; // { theme, master, masterPath, presDefault }
    }

    async build(slidePath, slideIdx) {
      const { pkg } = this;
      const slide = await pkg.xml(slidePath);
      const layoutPath = await pkg.relOfType(slidePath, "slideLayout");
      const layout = layoutPath ? await pkg.xml(layoutPath) : null;
      const master = this.ctx.master;
      const theme = this.ctx.theme;

      const slideTree = kid(kid(slide, "cSld"), "spTree");
      const layoutTree = kid(kid(layout, "cSld"), "spTree");
      const masterTree = kid(kid(master, "cSld"), "spTree");

      const background = this.#resolveBackground(slide, layout, master, theme);
      const items = [];
      const state = { z: 0 };
      const xf0 = { ox: 0, oy: 0, sx: 1, sy: 1 };

      // マスター・レイアウトの装飾 (プレースホルダ以外) を下層に描く
      for (const [tree, path] of [[masterTree, this.ctx.masterPath], [layoutTree, layoutPath]]) {
        if (!tree) continue;
        if (tree === layoutTree && at(layout, "showMasterSp") === "0") continue;
        const rels = await pkg.rels(path);
        await this.#walkTree(tree, xf0, items, state, {
          rels,
          path,
          skipPlaceholders: true,
          layoutTree,
          masterTree,
        });
      }
      const rels = await pkg.rels(slidePath);
      if (at(slide, "showMasterSp") !== "0") {
        await this.#walkTree(slideTree, xf0, items, state, {
          rels,
          path: slidePath,
          layoutTree,
          masterTree,
        });
      } else {
        await this.#walkTree(slideTree, xf0, items, state, {
          rels,
          path: slidePath,
          layoutTree,
          masterTree,
        });
      }

      return {
        id: `slide-${slideIdx + 1}`,
        slideNumber: slideIdx + 1,
        width: this.ctx.width,
        height: this.ctx.height,
        background,
        items,
      };
    }

    #resolveBackground(slide, layout, master, theme) {
      for (const node of [slide, layout, master]) {
        const bg = kid(kid(node, "cSld"), "bg");
        if (!bg) continue;
        const bgPr = kid(bg, "bgPr");
        if (bgPr) {
          const f = resolveFill(bgPr, theme);
          if (f) return f;
        }
        const ref = kid(bg, "bgRef");
        if (ref) {
          const c = resolveColorNode(firstColorNode(ref), theme);
          if (c) return { fillColor: c, fillGradient: null };
        }
      }
      return { fillColor: "#ffffff", fillGradient: null };
    }

    async #walkTree(tree, xf, items, state, env) {
      for (const node of tree.children) {
        try {
          if (node.name === "sp" || node.name === "cxnSp") {
            this.#addShape(node, xf, items, state, env);
          } else if (node.name === "pic") {
            await this.#addPicture(node, xf, items, state, env);
          } else if (node.name === "grpSp") {
            const gx = kid(kid(node, "grpSpPr"), "xfrm");
            let child = xf;
            if (gx) {
              const off = kid(gx, "off");
              const ext = kid(gx, "ext");
              const chOff = kid(gx, "chOff");
              const chExt = kid(gx, "chExt");
              const cw = Number(at(chExt, "cx")) || Number(at(ext, "cx")) || 1;
              const ch = Number(at(chExt, "cy")) || Number(at(ext, "cy")) || 1;
              const sx = (Number(at(ext, "cx")) || cw) / cw;
              const sy = (Number(at(ext, "cy")) || ch) / ch;
              child = {
                sx: xf.sx * sx,
                sy: xf.sy * sy,
                ox: xf.ox + (emu(at(off, "x")) - emu(at(chOff, "x")) * sx) * xf.sx,
                oy: xf.oy + (emu(at(off, "y")) - emu(at(chOff, "y")) * sy) * xf.sy,
              };
            }
            await this.#walkTree(node, child, items, state, env);
          } else if (node.name === "graphicFrame") {
            this.#addTable(node, xf, items, state);
          }
        } catch {
          // 個別要素の失敗でスライド全体を落とさない
        }
      }
    }

    /** 自分→レイアウト→マスターの順にプレースホルダの xfrm / bodyPr / lstStyle を探す */
    #placeholderChain(node, env) {
      const nv = kid(node, "nvSpPr") || kid(node, "nvPicPr") || kid(node, "nvCxnSpPr");
      const ph = kid(kid(nv, "nvPr"), "ph");
      if (!ph) return [];
      const key = phKey(ph);
      const chain = [];
      const lay = findPlaceholder(env.layoutTree, key);
      if (lay && lay !== node) chain.push(lay);
      const mas = findPlaceholder(env.masterTree, key);
      if (mas && mas !== node && mas !== lay) chain.push(mas);
      return chain;
    }

    #masterTextStyle(node) {
      const nv = kid(node, "nvSpPr");
      const ph = kid(kid(nv, "nvPr"), "ph");
      const master = this.ctx.master;
      const txStyles = kid(master, "txStyles");
      if (!ph) return this.ctx.presDefault;
      const type = at(ph, "type") || "body";
      if (type === "title" || type === "ctrTitle") return kid(txStyles, "titleStyle");
      if (["body", "subTitle", "obj"].includes(type) || at(ph, "idx")) {
        if (!at(ph, "type") || type === "body" || type === "subTitle" || type === "obj") {
          return kid(txStyles, "bodyStyle");
        }
      }
      return kid(txStyles, "otherStyle");
    }

    #addShape(node, xf, items, state, env) {
      const theme = this.ctx.theme;
      const isCxn = node.name === "cxnSp";
      const spPr = kid(node, "spPr");
      const chain = this.#placeholderChain(node, env);
      const isPh = Boolean(kid(kid(kid(node, "nvSpPr"), "nvPr"), "ph"));
      if (env.skipPlaceholders && isPh) return;

      // 位置: 自身 → 継承元
      let xfrm = kid(spPr, "xfrm");
      for (const c of chain) {
        if (xfrm) break;
        xfrm = kid(kid(c, "spPr"), "xfrm");
      }
      if (!xfrm) return;
      const off = kid(xfrm, "off");
      const ext = kid(xfrm, "ext");
      const x = xf.ox + emu(at(off, "x")) * xf.sx;
      const y = xf.oy + emu(at(off, "y")) * xf.sy;
      const w = emu(at(ext, "cx")) * xf.sx;
      const h = emu(at(ext, "cy")) * xf.sy;
      const angle = (Number(at(xfrm, "rot")) || 0) / 60000;

      // スタイル参照 (fillRef / lnRef / fontRef)
      const style = kid(node, "style");
      const refColor = (name) => {
        const ref = kid(style, name);
        return ref && at(ref, "idx") !== "0" ? resolveColorNode(firstColorNode(ref), theme) : null;
      };
      const phChainSpPr = [spPr, ...chain.map((c) => kid(c, "spPr"))];
      let fill;
      for (const sp of phChainSpPr) {
        fill = resolveFill(sp, theme);
        if (fill) break;
      }
      if (!fill) {
        const refFill = refColor("fillRef");
        fill = refFill
          ? { fillColor: refFill, fillGradient: null }
          : { fillColor: null, fillGradient: null };
      }
      let line;
      for (const sp of phChainSpPr) {
        line = readLine(kid(sp, "ln"), theme);
        if (line) break;
      }
      const lnRefColor = refColor("lnRef");
      if (!line) {
        line = lnRefColor && kid(kid(style, "lnRef"), "idx")
          ? { strokeWidth: 12700 / EMU_PER_UNIT }
          : {};
      }
      if (line.strokeColor === undefined && line.strokeWidth !== 0) {
        line.strokeColor = lnRefColor || null;
      }
      if (line.strokeWidth === undefined && line.strokeColor) {
        line.strokeWidth = 12700 / EMU_PER_UNIT;
      }

      const geom = kid(spPr, "prstGeom");
      const prst = at(geom, "prst") || (isPh ? "rect" : "rect");
      const isLine = isCxn || LINE_PRESETS.has(prst);
      const flipH = at(xfrm, "flipH") === "1";
      const flipV = at(xfrm, "flipV") === "1";

      const hasFill = Boolean(fill.fillColor || fill.fillGradient);
      const hasStroke = line.strokeWidth > 0 && line.strokeColor;
      const text = isCxn ? null : this.#buildText(node, chain);
      const shapeStyle = { ...fill, ...line };

      if (isLine) {
        // 線: 開始点→終了点。反転は座標を入れ替えて表現する
        const sx0 = flipH ? x + w : x;
        const sy0 = flipV ? y + h : y;
        items.push({
          id: at(kid(kid(node, "nvSpPr") || kid(node, "nvCxnSpPr"), "cNvPr"), "id") ||
            `s${state.z}`,
          kind: "shape",
          zIndex: state.z++,
          x: sx0,
          y: sy0,
          width: flipH ? -w : w,
          height: flipV ? -h : h,
          angle: 0,
          shapeStyle,
          pathInfo: null,
          isLine: true,
        });
        return;
      }

      if (hasFill || hasStroke) {
        items.push({
          id: at(kid(kid(node, "nvSpPr"), "cNvPr"), "id") || `s${state.z}`,
          kind: "shape",
          zIndex: state.z++,
          x,
          y,
          width: w,
          height: h,
          angle,
          shapeStyle,
          pathInfo: {
            ...((kid(spPr, "custGeom")
              ? buildCustomPath(kid(spPr, "custGeom"), w, h)
              : buildPathInfo(prst, w, h, readGuides(kid(geom, "avLst")))) || {}),
            horizontalFlip: flipH,
            verticalFlip: flipV,
          },
          isLine: false,
        });
      }
      if (text) {
        items.push({
          id: `text-${state.z}`,
          kind: "text",
          zIndex: state.z++,
          x,
          y,
          resolvedX: x,
          resolvedY: y,
          width: w,
          height: h,
          geomWidth: w,
          geomHeight: h,
          hasExplicitBox: true,
          naturalWidth: 0,
          naturalHeight: 0,
          angle,
          boxShapeStyle: null,
          shapeFillColor: null,
          shapeFillGradient: null,
          ...text,
        });
      }
    }

    #buildText(node, chain) {
      const txBody = kid(node, "txBody");
      if (!txBody) return null;
      const theme = this.ctx.theme;
      const paras = kids(txBody, "p");
      const plain = paras.map((p) =>
        p.children.filter((c) => c.name === "r" || c.name === "fld").map((r) =>
          kid(r, "t")?.text ?? ""
        ).join("")
      ).join("");
      if (!plain.trim()) return null;

      // bodyPr: 自身 → 継承元で属性ごとに上書き
      const bodyPrs = [
        ...chain.map((c) => kid(kid(c, "txBody"), "bodyPr")).reverse(),
        kid(txBody, "bodyPr"),
      ].filter(Boolean);
      const bp = {};
      for (const b of bodyPrs) Object.assign(bp, b.attrs);
      const pad = {
        left: emu(bp.lIns ?? 91440),
        right: emu(bp.rIns ?? 91440),
        top: emu(bp.tIns ?? 45720),
        bottom: emu(bp.bIns ?? 45720),
      };
      let fitNode = null;
      for (const b of bodyPrs) fitNode = kid(b, "normAutofit") || fitNode;
      const fontScale = (Number(at(fitNode, "fontScale")) || 100000) / 100000;
      const lnReduction = (Number(at(fitNode, "lnSpcReduction")) || 0) / 100000;
      const verticalAlign = { t: "top", ctr: "middle", b: "bottom" }[bp.anchor || "t"] || "top";

      // lstStyle 継承: txStyles → マスタープレースホルダ → レイアウト → 自身
      const baseStyle = this.#masterTextStyle(node);
      const lstChain = [
        baseStyle,
        ...chain.map((c) => kid(kid(c, "txBody"), "lstStyle")).reverse(),
        kid(txBody, "lstStyle"),
      ];

      // fontRef (図形スタイル) の既定色
      const fontRefColor = resolveColorNode(
        firstColorNode(kid(kid(node, "style"), "fontRef")),
        theme,
      );
      const isTitle = /title/i.test(at(kid(kid(kid(node, "nvSpPr"), "nvPr"), "ph"), "type") || "");
      const defaultFont = isTitle ? theme.fonts.majorLatin : theme.fonts.minorLatin;
      const defaultEa = isTitle ? theme.fonts.majorEa : theme.fonts.minorEa;

      const counters = new Map();
      const paragraphs = [];
      for (const p of paras) {
        const pPr = kid(p, "pPr");
        const level = Math.max(0, Math.min(8, Number(at(pPr, "lvl")) || 0));
        const props = mergeProps(
          fontRefColor ? { color: fontRefColor } : null,
          ...lstChain.map((l) => lvlProps(l, level, theme)),
          readParaProps(pPr, theme),
        );
        // バレットは lstStyle で定義されたものを段落の継承に使う
        const runs = [];
        const emitRun = (rPr, textStr) => {
          if (!textStr) return;
          const rp = mergeProps(props, readRunProps(rPr, theme));
          const fontName = CJK_RE.test(textStr)
            ? (rp.ea || defaultEa || rp.latin || defaultFont)
            : (rp.latin || defaultFont || rp.ea);
          runs.push({
            text: textStr,
            fontSize: (rp.sz || 36) * fontScale,
            fontName,
            color: rp.color || "#000000",
            backgroundColor: null,
            bold: Boolean(rp.b),
            italic: Boolean(rp.i),
            underline: Boolean(rp.u),
            strikethru: Boolean(rp.strike),
          });
        };
        for (const c of p.children) {
          if (c.name === "r" || c.name === "fld") emitRun(kid(c, "rPr"), kid(c, "t")?.text ?? "");
          else if (c.name === "br") emitRun(kid(c, "rPr"), " ");
        }
        const endProps = mergeProps(props, readRunProps(kid(p, "endParaRPr"), theme));
        const fontSize = runs[0]?.fontSize || (endProps.sz || 36) * fontScale;
        if (runs.length === 0) {
          runs.push({
            text: "",
            fontSize,
            fontName: defaultFont,
            color: "#000000",
            backgroundColor: null,
            bold: false,
            italic: false,
            underline: false,
            strikethru: false,
          });
        }

        let listMarker = "";
        const bu = props.bu;
        if (bu && !bu.none && runs.some((r) => r.text)) {
          if (bu.char) listMarker = `${bu.char} `;
          else if (bu.auto) {
            const next = (counters.get(level) ?? bu.startAt - 1) + 1;
            counters.set(level, next);
            listMarker = `${formatAutoNum(bu.auto, next)} `;
          }
        } else {
          counters.delete(level);
        }

        const marL = Math.max(0, props.marL || 0);
        const indent = props.indent || 0;
        const spc = (v) => v?.pts ?? (v?.pct ? v.pct * fontSize : 0);
        paragraphs.push({
          align: props.algn || "left",
          lineHeight: 1.2,
          lineSpacing: props.lnSpc?.pct || lnReduction
            ? { mode: 0, amount: (props.lnSpc?.pct ?? 1) - lnReduction }
            : null,
          spaceBefore: spc(props.spcBef),
          spaceAfter: spc(props.spcAft),
          leftIndent: marL,
          firstLineIndent: Math.max(0, marL + indent),
          rightIndent: 0,
          listMarker,
          fontSize,
          fontName: runs[0]?.fontName,
          runs,
        });
      }

      return {
        plainText: plain,
        paragraphs,
        align: paragraphs[0]?.align || "left",
        lineHeight: 1.2,
        lineSpacing: null,
        fontSize: paragraphs[0]?.fontSize || 36,
        color: paragraphs[0]?.runs[0]?.color || "#000000",
        padding: pad,
        verticalAlign,
      };
    }

    async #addPicture(node, xf, items, state, env) {
      const blipFill = kid(node, "blipFill");
      const embed = at(kid(blipFill, "blip"), "r:embed");
      if (!embed) return;
      const rel = env.rels.get(embed);
      if (!rel) return;
      const bytes = await this.pkg.zip.readEntry(rel.target);
      if (!bytes?.length) return;
      const chain = this.#placeholderChain(node, env);
      let xfrm = kid(kid(node, "spPr"), "xfrm");
      for (const c of chain) {
        if (xfrm) break;
        xfrm = kid(kid(c, "spPr"), "xfrm");
      }
      if (!xfrm) return;
      const off = kid(xfrm, "off");
      const ext = kid(xfrm, "ext");
      const fx = xf.ox + emu(at(off, "x")) * xf.sx;
      const fy = xf.oy + emu(at(off, "y")) * xf.sy;
      const fw = emu(at(ext, "cx")) * xf.sx;
      const fh = emu(at(ext, "cy")) * xf.sy;
      if (fw <= 0 || fh <= 0) return;

      // srcRect (切り抜き) は「拡大した全体画像 + 枠でクリップ」で表現する
      const src = kid(blipFill, "srcRect");
      const pct = (name) => (Number(at(src, name)) || 0) / 100000;
      const l = pct("l");
      const t = pct("t");
      const r = pct("r");
      const b = pct("b");
      const fullW = fw / Math.max(0.01, 1 - l - r);
      const fullH = fh / Math.max(0.01, 1 - t - b);
      const ext0 = (rel.target.split(".").pop() || "").toLowerCase();
      const mimeType = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        bmp: "image/bmp",
        webp: "image/webp",
        svg: "image/svg+xml",
      }[ext0] || "image/png";
      const hasCrop = l || t || r || b;
      items.push({
        id: at(kid(kid(node, "nvPicPr"), "cNvPr"), "id") || `p${state.z}`,
        kind: "image",
        zIndex: state.z++,
        x: fx - l * fullW,
        y: fy - t * fullH,
        width: fullW,
        height: fullH,
        angle: (Number(at(xfrm, "rot")) || 0) / 60000,
        opacity: 1,
        maskRect: hasCrop ? { x: l * fullW, y: t * fullH, width: fw, height: fh } : null,
        bytes,
        mimeType,
      });
    }

    /** 表: セルごとに塗り矩形 + テキストへ展開する (罫線は細い灰色の枠で近似) */
    #addTable(node, xf, items, state) {
      const tbl = kid(kid(kid(node, "graphic"), "graphicData"), "tbl");
      if (!tbl) return;
      const xfrm = kid(node, "xfrm");
      const off = kid(xfrm, "off");
      const ox = xf.ox + emu(at(off, "x")) * xf.sx;
      const oy = xf.oy + emu(at(off, "y")) * xf.sy;
      const cols = kids(kid(tbl, "tblGrid"), "gridCol").map((c) => emu(at(c, "w")) * xf.sx);
      let y = oy;
      for (const tr of kids(tbl, "tr")) {
        const rowH = emu(at(tr, "h")) * xf.sy;
        let x = ox;
        let ci = 0;
        for (const tc of kids(tr, "tc")) {
          const span = Number(at(tc, "gridSpan")) || 1;
          const cw = cols.slice(ci, ci + span).reduce((a, v) => a + v, 0);
          ci += span;
          if (at(tc, "hMerge") === "1" || at(tc, "vMerge") === "1") {
            x += cw;
            continue;
          }
          const tcPr = kid(tc, "tcPr");
          const fill = resolveFill(tcPr, this.ctx.theme) || { fillColor: null, fillGradient: null };
          items.push({
            id: `tc-${state.z}`,
            kind: "shape",
            zIndex: state.z++,
            x,
            y,
            width: cw,
            height: rowH,
            angle: 0,
            shapeStyle: { ...fill, strokeWidth: 1, strokeColor: "#bfbfbf" },
            pathInfo: null,
            isLine: false,
          });
          const text = this.#buildText(
            { children: [kid(tc, "txBody")].filter(Boolean), name: "sp", attrs: {} },
            [],
          );
          if (text) {
            const p = {
              left: emu(at(tcPr, "marL") ?? 91440),
              right: emu(at(tcPr, "marR") ?? 91440),
              top: emu(at(tcPr, "marT") ?? 45720),
              bottom: emu(at(tcPr, "marB") ?? 45720),
            };
            items.push({
              id: `tct-${state.z}`,
              kind: "text",
              zIndex: state.z++,
              x,
              y,
              resolvedX: x,
              resolvedY: y,
              width: cw,
              height: rowH,
              geomWidth: cw,
              geomHeight: rowH,
              hasExplicitBox: true,
              naturalWidth: 0,
              naturalHeight: 0,
              angle: 0,
              boxShapeStyle: null,
              shapeFillColor: null,
              shapeFillGradient: null,
              ...text,
              padding: p,
              verticalAlign: { t: "top", ctr: "middle", b: "bottom" }[at(tcPr, "anchor") || "t"] ||
                "top",
            });
          }
          x += cw;
        }
        y += rowH;
      }
    }
  }

  // ---------------------------------------------------------------- 公開 API

  const VIDEO_EXTS = new Set(["mp4", "m4v", "mov", "wmv", "avi", "mpg", "mpeg", "webm", "mkv"]);
  const AUDIO_EXTS = new Set(["m4a", "mp3", "wav", "wma", "aac", "ogg", "flac"]);

  async function openPresentation(inputBytes) {
    const ZipReaderClass = root.ZipReader || globalThis.ManabaExt?.ZipReader;
    if (!ZipReaderClass) throw new Error("zip_reader_unavailable");
    const pkg = new Package(new ZipReaderClass(inputBytes));
    const presPath = "ppt/presentation.xml";
    const pres = await pkg.xml(presPath);
    if (!pres) throw new Error("not_a_pptx");
    const presRels = await pkg.rels(presPath);
    const slidePaths = kids(kid(pres, "sldIdLst"), "sldId")
      .map((s) => presRels.get(at(s, "r:id"))?.target)
      .filter(Boolean);
    return { pkg, pres, presPath, slidePaths };
  }

  class PptxExtractor {
    /**
     * .pptx バイト列から scene 群を抽出する
     * @param {Uint8Array} inputBytes
     * @returns {Promise<{ scenes: Array<object> }>}
     */
    static async extractDocument(inputBytes) {
      const { pkg, pres, slidePaths } = await openPresentation(inputBytes);
      const sldSz = kid(pres, "sldSz");
      const width = emu(at(sldSz, "cx")) || 1920;
      const height = emu(at(sldSz, "cy")) || 1080;

      const scenes = [];
      const masterCache = new Map();
      for (let i = 0; i < slidePaths.length; i++) {
        const slidePath = slidePaths[i];
        const layoutPath = await pkg.relOfType(slidePath, "slideLayout");
        const masterPath = layoutPath ? await pkg.relOfType(layoutPath, "slideMaster") : null;
        if (!masterPath) throw new Error("slide_master_not_found");
        if (!masterCache.has(masterPath)) {
          const master = await pkg.xml(masterPath);
          const theme = await loadTheme(pkg, masterPath, master);
          masterCache.set(masterPath, { master, theme });
        }
        const { master, theme } = masterCache.get(masterPath);
        const builder = new SlideBuilder(pkg, {
          theme,
          master,
          masterPath,
          width,
          height,
          presDefault: kid(pres, "defaultTextStyle"),
        });
        scenes.push(await builder.build(slidePath, i));
      }
      return { scenes };
    }
  }

  /**
   * スライドに埋め込まれた動画 (指定時は音声も) をそのまま取り出す。変換はしない
   * @param {Uint8Array} inputBytes
   * @param {{ includeAudio?: boolean }} [options]
   * @returns {Promise<Array<{ slide: number, name: string, ext: string, kind: "video"|"audio", bytes: Uint8Array }>>}
   */
  PptxExtractor.extractMedia = async function extractMedia(inputBytes, options = {}) {
    const { pkg, slidePaths } = await openPresentation(inputBytes);
    const out = [];
    const seen = new Set();
    for (let i = 0; i < slidePaths.length; i++) {
      for (const rel of (await pkg.rels(slidePaths[i])).values()) {
        if (!["video", "audio", "media"].includes(rel.type) || seen.has(rel.target)) continue;
        const ext = (rel.target.split(".").pop() || "").toLowerCase();
        const kind = VIDEO_EXTS.has(ext) ? "video" : AUDIO_EXTS.has(ext) ? "audio" : null;
        if (!kind || (kind === "audio" && !options.includeAudio)) continue;
        const bytes = await pkg.zip.readEntry(rel.target);
        if (!bytes?.length) continue;
        seen.add(rel.target);
        out.push({
          slide: i + 1,
          name: rel.target.split("/").pop(),
          ext,
          kind,
          bytes,
        });
      }
    }
    return out;
  };

  PptxExtractor.parseXml = parseXml;
  root.PptxExtractor = PptxExtractor;
})();
