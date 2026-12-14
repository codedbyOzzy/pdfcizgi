(function (global) {
  'use strict';

  function bytesToBinaryString(uint8) {
    const chunkSize = 0x8000;
    const parts = [];
    for (let i = 0; i < uint8.length; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, uint8.subarray(i, i + chunkSize)));
    }
    return parts.join('');
  }

  function binaryStringToBytes(str) {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      bytes[i] = str.charCodeAt(i) & 0xff;
    }
    return bytes;
  }

  function mulMatrix(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
  }

  function applyMatrix(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  function isNumberToken(tok) {
    return tok && tok.type === 'word' && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(tok.text);
  }

  function tokenizeContentStream(str) {
    const tokens = [];
    const len = str.length;
    let i = 0;

    while (i < len) {
      const ch = str.charCodeAt(i);
      // Whitespace
      if (ch <= 32) {
        i++;
        continue;
      }
      // Comment
      if (ch === 37) { // '%'
        while (i < len && str.charCodeAt(i) !== 10 && str.charCodeAt(i) !== 13) i++;
        continue;
      }
      // Literal string (...)
      if (ch === 40) { // '('
        const start = i;
        let depth = 1;
        i++;
        while (i < len && depth > 0) {
          const c = str.charCodeAt(i);
          if (c === 92) { // '\'
            i += 2;
            continue;
          }
          if (c === 40) depth++;
          else if (c === 41) depth--;
          i++;
        }
        tokens.push({ type: 'str', text: str.slice(start, i), start, end: i });
        continue;
      }
      // Hex string <...> or dict <<...>>
      if (ch === 60) { // '<'
        const start = i;
        if (i + 1 < len && str.charCodeAt(i + 1) === 60) {
          tokens.push({ type: 'delim', text: '<<', start, end: i + 2 });
          i += 2;
        } else {
          i++;
          while (i < len && str.charCodeAt(i) !== 62) i++;
          if (i < len) i++;
          tokens.push({ type: 'hex', text: str.slice(start, i), start, end: i });
        }
        continue;
      }
      if (ch === 62) { // '>'
        const start = i;
        if (i + 1 < len && str.charCodeAt(i + 1) === 62) {
          tokens.push({ type: 'delim', text: '>>', start, end: i + 2 });
          i += 2;
        } else {
          tokens.push({ type: 'delim', text: '>', start, end: i + 1 });
          i++;
        }
        continue;
      }
      // Array / Name delimiters
      if (ch === 91 || ch === 93 || ch === 123 || ch === 125) { // [ ] { }
        tokens.push({ type: 'delim', text: str[i], start: i, end: i + 1 });
        i++;
        continue;
      }
      // Name /...
      if (ch === 47) { // '/'
        const start = i;
        i++;
        while (i < len) {
          const c = str.charCodeAt(i);
          if (c <= 32 || c === 47 || c === 91 || c === 93 || c === 40 || c === 41 || c === 60 || c === 62 || c === 37) break;
          i++;
        }
        tokens.push({ type: 'name', text: str.slice(start, i), start, end: i });
        continue;
      }
      // Regular word (number or operator)
      const start = i;
      while (i < len) {
        const c = str.charCodeAt(i);
        if (c <= 32 || c === 47 || c === 91 || c === 93 || c === 40 || c === 41 || c === 60 || c === 62 || c === 37 || c === 123 || c === 125) break;
        i++;
      }
      tokens.push({ type: 'word', text: str.slice(start, i), start, end: i });
    }
    return tokens;
  }

  async function extractTextLines(pdfJsPage) {
    const tc = await pdfJsPage.getTextContent();
    const view = pdfJsPage.view || [0, 0, 595, 842];
    const items = [];
    for (const item of tc.items) {
      if (!item.str || !item.str.trim()) continue;
      const tr = item.transform;
      const fontSize = Math.max(4, Math.hypot(tr[2], tr[3]) || item.height || 8);
      const x = tr[4] + view[0];
      const yBase = tr[5] + view[1];
      const w = Math.max(1, item.width || 0);
      items.push({ xMin: x, xMax: x + w, yBase, fontSize });
    }

    items.sort((a, b) => b.yBase - a.yBase || a.xMin - b.xMin);

    const lines = [];
    for (const it of items) {
      let target = null;
      for (const ln of lines) {
        if (Math.abs(ln.yBase - it.yBase) <= 4.5) {
          target = ln;
          break;
        }
      }
      if (!target) {
        lines.push({
          xMin: it.xMin,
          xMax: it.xMax,
          yBase: it.yBase,
          fontSize: it.fontSize,
          strikeMinY: it.yBase + 0.05 * it.fontSize,
          strikeMaxY: it.yBase + 0.85 * it.fontSize,
        });
      } else {
        target.xMin = Math.min(target.xMin, it.xMin);
        target.xMax = Math.max(target.xMax, it.xMax);
        // Prefer larger font size as main line baseline (so superscripts don't pull baseline up)
        if (it.fontSize > target.fontSize * 1.1) {
          target.yBase = it.yBase;
          target.fontSize = it.fontSize;
        } else {
          target.fontSize = Math.max(target.fontSize, it.fontSize);
        }
        target.strikeMinY = target.yBase + 0.05 * target.fontSize;
        target.strikeMaxY = target.yBase + 0.85 * target.fontSize;
      }
    }
    return { lines, items };
  }

  function overlapsAnyTextLine(minX, maxX, yCenter, textItems, isRect) {
    const lineSpan = Math.max(1, maxX - minX);
    const intervals = [];
    for (const it of textItems) {
      const yLo = isRect ? it.yBase + 0.12 * it.fontSize : it.yBase + 0.05 * it.fontSize;
      const yHi = isRect ? it.yBase + 0.78 * it.fontSize : it.yBase + 0.85 * it.fontSize;
      if (yCenter >= yLo && yCenter <= yHi) {
        const pad = isRect ? 3 : 5;
        const o0 = Math.max(minX, it.xMin - pad);
        const o1 = Math.min(maxX, it.xMax + pad);
        if (o1 > o0) intervals.push([o0, o1]);
      }
    }
    if (intervals.length === 0) return false;
    intervals.sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let curStart = intervals[0][0];
    let curEnd = intervals[0][1];
    for (let i = 1; i < intervals.length; i++) {
      if (intervals[i][0] <= curEnd) {
        curEnd = Math.max(curEnd, intervals[i][1]);
      } else {
        covered += curEnd - curStart;
        curStart = intervals[i][0];
        curEnd = intervals[i][1];
      }
    }
    covered += curEnd - curStart;
    return covered / lineSpan >= (isRect ? 0.55 : 0.45);
  }

  function scanAndCleanStream(rawStr, textItems, pageWidth, options) {
    const aggressive = Boolean(options && options.aggressive);
    const tokens = tokenizeContentStream(rawStr);
    const ctmStack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    let lineWidth = 1.0;
    let inText = false;

    // Simple path tracking
    let pathState = 'none'; // 'none' | 'm' | 'ml' | 'rect' | 'complex'
    let pathStartOffset = -1;
    let p0 = null;
    let p1 = null;
    let rectSpec = null;

    const removals = [];
    const segments = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type !== 'word') continue;
      const op = tok.text;

      if (op === 'BT') {
        inText = true;
        pathState = 'none';
        continue;
      }
      if (op === 'ET') {
        inText = false;
        pathState = 'none';
        continue;
      }
      if (inText) continue;

      if (op === 'q') {
        ctmStack.push({ ctm: ctm.slice(), lineWidth });
        pathState = 'none';
        continue;
      }
      if (op === 'Q') {
        if (ctmStack.length > 0) {
          const prev = ctmStack.pop();
          ctm = prev.ctm;
          lineWidth = prev.lineWidth;
        }
        pathState = 'none';
        continue;
      }
      if (op === 'cm' && i >= 6) {
        const nums = tokens.slice(i - 6, i);
        if (nums.every(isNumberToken)) {
          const m = nums.map((t) => parseFloat(t.text));
          ctm = mulMatrix(ctm, m);
        }
        pathState = 'none';
        continue;
      }
      if (op === 'w' && i >= 1 && isNumberToken(tokens[i - 1])) {
        lineWidth = parseFloat(tokens[i - 1].text);
        continue;
      }

      if (op === 'm' && i >= 2 && isNumberToken(tokens[i - 2]) && isNumberToken(tokens[i - 1])) {
        if (pathState === 'none') {
          pathState = 'm';
          pathStartOffset = tokens[i - 2].start;
          p0 = [parseFloat(tokens[i - 2].text), parseFloat(tokens[i - 1].text)];
          p1 = null;
        } else {
          pathState = 'complex';
        }
        continue;
      }

      if (op === 'l' && i >= 2 && isNumberToken(tokens[i - 2]) && isNumberToken(tokens[i - 1])) {
        if (pathState === 'm') {
          pathState = 'ml';
          p1 = [parseFloat(tokens[i - 2].text), parseFloat(tokens[i - 1].text)];
        } else {
          pathState = 'complex';
        }
        continue;
      }

      if (op === 're' && i >= 4 && isNumberToken(tokens[i - 4]) && isNumberToken(tokens[i - 3]) && isNumberToken(tokens[i - 2]) && isNumberToken(tokens[i - 1])) {
        if (pathState === 'none') {
          pathState = 'rect';
          pathStartOffset = tokens[i - 4].start;
          rectSpec = [
            parseFloat(tokens[i - 4].text),
            parseFloat(tokens[i - 3].text),
            parseFloat(tokens[i - 2].text),
            parseFloat(tokens[i - 1].text),
          ];
        } else {
          pathState = 'complex';
        }
        continue;
      }

      if (op === 'c' || op === 'v' || op === 'y' || op === 'h') {
        pathState = 'complex';
        continue;
      }

      if (op === 'S' || op === 's' || op === 'B' || op === 'b') {
        if (pathState === 'ml' && p0 && p1) {
          const u0 = applyMatrix(ctm, p0[0], p0[1]);
          const u1 = applyMatrix(ctm, p1[0], p1[1]);
          const dy = Math.abs(u1[1] - u0[1]);
          const dx = Math.abs(u1[0] - u0[0]);
          if (dy <= 1.0 && dx >= 1.5) {
            const minX = Math.min(u0[0], u1[0]);
            const maxX = Math.max(u0[0], u1[0]);
            const yMid = 0.5 * (u0[1] + u1[1]);
            const isMatch = aggressive
              ? dx < pageWidth * 0.92 && lineWidth <= 2.5
              : overlapsAnyTextLine(minX, maxX, yMid, textItems, false);

            if (isMatch) {
              let endOffset = tok.end;
              if (rawStr[endOffset] === '\r') endOffset++;
              if (rawStr[endOffset] === '\n') endOffset++;
              removals.push([pathStartOffset, endOffset]);
              segments.push({ x0: minX, y0: yMid - 1.5, x1: maxX, y1: yMid + 1.5 });
            }
          }
        }
        pathState = 'none';
        continue;
      }

      if (op === 'f' || op === 'F' || op === 'f*') {
        if (pathState === 'rect' && rectSpec) {
          const [rx, ry, rw, rh] = rectSpec;
          const u0 = applyMatrix(ctm, rx, ry);
          const u1 = applyMatrix(ctm, rx + rw, ry + rh);
          const minX = Math.min(u0[0], u1[0]);
          const maxX = Math.max(u0[0], u1[0]);
          const minY = Math.min(u0[1], u1[1]);
          const maxY = Math.max(u0[1], u1[1]);
          const wU = maxX - minX;
          const hU = maxY - minY;
          if (hU >= 0.2 && hU <= 2.5 && wU >= 2.0) {
            const yCenter = 0.5 * (minY + maxY);
            const isMatch = aggressive
              ? wU < pageWidth * 0.92
              : wU < pageWidth * 0.85 && overlapsAnyTextLine(minX, maxX, yCenter, textItems, true);
            if (isMatch) {
              let endOffset = tok.end;
              if (rawStr[endOffset] === '\r') endOffset++;
              if (rawStr[endOffset] === '\n') endOffset++;
              removals.push([pathStartOffset, endOffset]);
              segments.push({ x0: minX, y0: minY - 1, x1: maxX, y1: maxY + 1 });
            }
          }
        }
        pathState = 'none';
        continue;
      }

      if (op === 'n' || op === 'B*' || op === 'b*' || op === 'W' || op === 'W*') {
        pathState = 'none';
      }
    }

    if (removals.length === 0) {
      return { cleanedStr: rawStr, removedCount: 0, segments };
    }

    let out = '';
    let cursor = 0;
    for (const [start, end] of removals) {
      if (start >= cursor) {
        out += rawStr.slice(cursor, start);
        cursor = end;
      }
    }
    out += rawStr.slice(cursor);

    return { cleanedStr: out, removedCount: removals.length, segments };
  }

  function getStreamInfo(pdfDoc, streamObj) {
    const { PDFRawStream, PDFName, PDFArray } = PDFLib;
    if (!(streamObj instanceof PDFRawStream)) return null;
    const dict = streamObj.dict;
    const filter = dict.get(PDFName.of('Filter'));
    let isFlate = false;
    if (filter) {
      const fLookup = pdfDoc.context.lookup(filter);
      if (fLookup instanceof PDFName && fLookup.asString() === '/FlateDecode') {
        isFlate = true;
      } else if (fLookup instanceof PDFArray && fLookup.size() === 1) {
        const first = pdfDoc.context.lookup(fLookup.get(0));
        if (first instanceof PDFName && first.asString() === '/FlateDecode') isFlate = true;
      } else {
        return null; // Unsupported filter chain
      }
    }
    const rawBytes = streamObj.contents;
    const plainBytes = isFlate ? pako.inflate(rawBytes) : rawBytes;
    return { dict, isFlate, plainBytes };
  }

  function getStrikeOutAnnots(pdfDoc, page) {
    const { PDFName, PDFArray, PDFDict } = PDFLib;
    const annotsVal = page.node.get(PDFName.of('Annots'));
    if (!annotsVal) return [];
    const annotsArr = pdfDoc.context.lookup(annotsVal);
    if (!(annotsArr instanceof PDFArray)) return [];
    const found = [];
    for (let i = 0; i < annotsArr.size(); i++) {
      const item = annotsArr.get(i);
      const dict = pdfDoc.context.lookup(item);
      if (dict instanceof PDFDict) {
        const subtype = pdfDoc.context.lookup(dict.get(PDFName.of('Subtype')));
        if (subtype instanceof PDFName && subtype.asString() === '/StrikeOut') {
          let rect = null;
          const rectArr = pdfDoc.context.lookup(dict.get(PDFName.of('Rect')));
          if (rectArr instanceof PDFArray && rectArr.size() === 4) {
            rect = {
              x0: rectArr.get(0).asNumber(),
              y0: rectArr.get(1).asNumber(),
              x1: rectArr.get(2).asNumber(),
              y1: rectArr.get(3).asNumber(),
            };
          }
          found.push({ index: i, rect });
        }
      }
    }
    return found;
  }

  function removeStrikeOutAnnots(pdfDoc, page) {
    const { PDFName, PDFArray } = PDFLib;
    const found = getStrikeOutAnnots(pdfDoc, page);
    if (found.length === 0) return 0;
    const annotsArr = pdfDoc.context.lookup(page.node.get(PDFName.of('Annots')));
    if (!(annotsArr instanceof PDFArray)) return 0;
    for (let k = found.length - 1; k >= 0; k--) {
      annotsArr.remove(found[k].index);
    }
    return found.length;
  }

  async function processVectorPage(pdfDoc, pdfJsDoc, pageIndex, options, modify) {
    const { PDFName, PDFArray, PDFRef, PDFRawStream, PDFNumber } = PDFLib;
    const page = pdfDoc.getPage(pageIndex);
    const pdfJsPage = await pdfJsDoc.getPage(pageIndex + 1);
    const { lines: textLines, items: textItems } = await extractTextLines(pdfJsPage);
    const { width } = page.getSize();

    const segments = [];
    let removedCount = 0;

    // 1. Check StrikeOut annotations
    const strikeAnnots = getStrikeOutAnnots(pdfDoc, page);
    for (const a of strikeAnnots) {
      if (a.rect) segments.push(a.rect);
    }
    if (modify && strikeAnnots.length > 0) {
      removedCount += removeStrikeOutAnnots(pdfDoc, page);
    } else {
      removedCount += strikeAnnots.length;
    }

    // 2. Process /Contents stream(s)
    const contentsVal = page.node.get(PDFName.of('Contents'));
    if (contentsVal) {
      const entries = [];
      const lookedUp = pdfDoc.context.lookup(contentsVal);
      if (lookedUp instanceof PDFRawStream) {
        entries.push({ ref: contentsVal instanceof PDFRef ? contentsVal : null, stream: lookedUp });
      } else if (lookedUp instanceof PDFArray) {
        for (let i = 0; i < lookedUp.size(); i++) {
          const item = lookedUp.get(i);
          const s = pdfDoc.context.lookup(item);
          if (s instanceof PDFRawStream) {
            entries.push({ ref: item instanceof PDFRef ? item : null, stream: s });
          }
        }
      }

      for (const entry of entries) {
        const info = getStreamInfo(pdfDoc, entry.stream);
        if (!info) continue;
        const rawStr = bytesToBinaryString(info.plainBytes);
        const res = scanAndCleanStream(rawStr, textItems, width, options);
        if (res.removedCount > 0) {
          removedCount += res.removedCount;
          segments.push(...res.segments);
          if (modify) {
            const cleanPlainBytes = binaryStringToBytes(res.cleanedStr);
            const finalBytes = info.isFlate ? pako.deflate(cleanPlainBytes) : cleanPlainBytes;
            const newDict = info.dict.clone(pdfDoc.context);
            newDict.set(PDFName.of('Length'), PDFNumber.of(finalBytes.length));
            if (info.isFlate) {
              newDict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
            }
            const newStream = PDFRawStream.of(newDict, finalBytes);
            if (entry.ref) {
              pdfDoc.context.assign(entry.ref, newStream);
            } else {
              page.node.set(PDFName.of('Contents'), newStream);
            }
          }
        }
      }
    }

    return {
      textItemCount: textLines.length,
      removedCount,
      segments,
    };
  }

  global.VectorCleaner = {
    extractTextLines,
    analyzeVectorPage: (pdfDoc, pdfJsDoc, pageIndex, options) =>
      processVectorPage(pdfDoc, pdfJsDoc, pageIndex, options, false),
    cleanVectorPage: (pdfDoc, pdfJsDoc, pageIndex, options) =>
      processVectorPage(pdfDoc, pdfJsDoc, pageIndex, options, true),
  };
})(window);
