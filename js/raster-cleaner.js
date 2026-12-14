(function (global) {
  'use strict';

  function getRenderScale(viewport1x) {
    const maxDim = Math.max(viewport1x.width, viewport1x.height);
    return Math.min(3.2, 3509 / maxDim);
  }

  async function renderPageToCanvas(pdfJsPage, scale) {
    const vp = pdfJsPage.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfJsPage.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas, ctx, width: canvas.width, height: canvas.height, scale };
  }

  function computeGrayBuffer(data, width, height) {
    const gray = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }
    return gray;
  }

  function hasVerticalStemAt(gray, width, height, x, y, darkThresh, minHalfSpan) {
    let up = 0;
    for (let dy = 1; dy <= minHalfSpan + 6; dy++) {
      if (y - dy < 0) break;
      if (gray[(y - dy) * width + x] < darkThresh) up++;
      else break;
    }
    let down = 0;
    for (let dy = 1; dy <= minHalfSpan + 6; dy++) {
      if (y + dy >= height) break;
      if (gray[(y + dy) * width + x] < darkThresh) down++;
      else break;
    }
    return up + down >= minHalfSpan * 2;
  }

  function verifyTextAroundRun(gray, width, height, x0, x1, y, darkThresh, isManual) {
    const runLen = x1 - x0 + 1;
    // Reject near-full-page horizontal table rules
    if (!isManual && runLen > width * 0.86) return false;

    // Reject if endpoints attach directly to long vertical border lines
    if (!isManual) {
      if (
        hasVerticalStemAt(gray, width, height, Math.max(0, x0), y, darkThresh, 16) ||
        hasVerticalStemAt(gray, width, height, Math.min(width - 1, x1), y, darkThresh, 16)
      ) {
        return false;
      }
    }

    const minOff = 4;
    const maxOff = 12;
    let upperCols = 0;
    let lowerCols = 0;
    let upperTrans = 0;
    let lowerTrans = 0;
    let prevU = false;
    let prevL = false;

    for (let x = x0; x <= x1; x++) {
      let hasU = false;
      for (let dy = minOff; dy <= maxOff; dy++) {
        if (y - dy >= 0 && gray[(y - dy) * width + x] < darkThresh) {
          hasU = true;
          break;
        }
      }
      let hasL = false;
      for (let dy = minOff; dy <= maxOff; dy++) {
        if (y + dy < height && gray[(y + dy) * width + x] < darkThresh) {
          hasL = true;
          break;
        }
      }
      if (hasU) upperCols++;
      if (hasL) lowerCols++;
      if (x > x0) {
        if (hasU !== prevU) upperTrans++;
        if (hasL !== prevL) lowerTrans++;
      }
      prevU = hasU;
      prevL = hasL;
    }

    const uRatio = upperCols / runLen;
    const lRatio = lowerCols / runLen;
    const transitions = upperTrans + lowerTrans;

    if (isManual) {
      return (uRatio >= 0.05 || lRatio >= 0.05) && transitions >= 2;
    }
    return uRatio >= 0.08 && lRatio >= 0.05 && upperTrans >= 3 && lowerTrans >= 3;
  }

  function detectRasterStrikethroughs(imageData, scale, options) {
    const { width, height, data } = imageData;
    const sensitivity = (options && options.sensitivity) || 2; // 1=conservative, 2=balanced, 3=sensitive
    const regions = options && options.regions && options.regions.length > 0 ? options.regions : null;

    const darkThresh = sensitivity === 1 ? 125 : sensitivity === 3 ? 155 : 140;
    const sFactor = scale / 3.0;
    const maxGap = Math.max(2, Math.round(2 * sFactor));
    const minRunAuto = Math.max(24, Math.round((sensitivity === 3 ? 26 : 36) * sFactor));
    const minRunManual = Math.max(14, Math.round(16 * sFactor));

    const gray = computeGrayBuffer(data, width, height);

    const searchBoxes = regions
      ? regions.map((r) => ({
          x0: Math.max(0, Math.floor(r.x0)),
          y0: Math.max(0, Math.floor(r.y0)),
          x1: Math.min(width - 1, Math.ceil(r.x1)),
          y1: Math.min(height - 1, Math.ceil(r.y1)),
          isManual: true,
        }))
      : [
          {
            x0: Math.floor(width * 0.04),
            y0: Math.floor(height * 0.04),
            x1: Math.ceil(width * 0.96),
            y1: Math.ceil(height * 0.96),
            isManual: false,
          },
        ];

    const rowRuns = [];

    for (const box of searchBoxes) {
      const minRun = box.isManual ? minRunManual : minRunAuto;
      for (let y = box.y0; y <= box.y1; y++) {
        const rowOff = y * width;
        let x = box.x0;
        while (x <= box.x1) {
          if (gray[rowOff + x] < darkThresh) {
            const startX = x;
            let endX = x;
            let gap = 0;
            x++;
            while (x <= box.x1) {
              if (gray[rowOff + x] < darkThresh) {
                endX = x;
                gap = 0;
              } else {
                gap++;
                if (gap > maxGap) break;
              }
              x++;
            }
            const runLen = endX - startX + 1;
            if (runLen >= minRun) {
              if (verifyTextAroundRun(gray, width, height, startX, endX, y, darkThresh, box.isManual)) {
                rowRuns.push({ x0: startX, x1: endX, y });
              }
            }
          } else {
            x++;
          }
        }
      }
    }

    // Merge vertically consecutive runs with horizontal overlap
    rowRuns.sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const maxBandH = Math.max(5, Math.round(6 * sFactor));
    const segments = [];

    for (const r of rowRuns) {
      let merged = false;
      for (let i = segments.length - 1; i >= 0; i--) {
        const seg = segments[i];
        if (r.y - seg.yBot > 2) {
          if (r.y - seg.yBot > 4) break;
          continue;
        }
        const overlap = Math.min(seg.x1, r.x1) - Math.max(seg.x0, r.x0);
        if (overlap > 8 && r.y - seg.yTop + 1 <= maxBandH) {
          seg.x0 = Math.min(seg.x0, r.x0);
          seg.x1 = Math.max(seg.x1, r.x1);
          seg.yBot = Math.max(seg.yBot, r.y);
          merged = true;
          break;
        }
      }
      if (!merged) {
        segments.push({ x0: r.x0, x1: r.x1, yTop: r.y, yBot: r.y });
      }
    }

    // Filter out anything taller than a strikethrough band
    return segments.filter((s) => s.yBot - s.yTop + 1 <= maxBandH);
  }

  function cleanRasterImageData(imageData, segments) {
    const out = new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
    const { width, height, data } = out;

    const getLum = (x, y) => {
      const idx = (y * width + x) * 4;
      return (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
    };

    const pickCleanRef = (x, yStart, dir) => {
      for (let step = 0; step < 3; step++) {
        const yy = Math.max(0, Math.min(height - 1, yStart + dir * step));
        const idx = (yy * width + x) * 4;
        const lum = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
        if (step === 0 && lum >= 155) {
          return { r: data[idx], g: data[idx + 1], b: data[idx + 2], lum };
        }
        if (step > 0 && lum >= 165) {
          return { r: data[idx], g: data[idx + 1], b: data[idx + 2], lum };
        }
      }
      const yy = Math.max(0, Math.min(height - 1, yStart));
      const idx = (yy * width + x) * 4;
      return {
        r: data[idx],
        g: data[idx + 1],
        b: data[idx + 2],
        lum: getLum(x, yy),
      };
    };

    for (const seg of segments) {
      const yA = Math.max(1, seg.yTop - 1);
      const yB = Math.min(height - 2, seg.yBot + 1);
      const span = Math.max(1, yB - yA);

      for (let x = seg.x0; x <= seg.x1; x++) {
        const pA = pickCleanRef(x, yA - 1, -1);
        const pB = pickCleanRef(x, yB + 1, +1);

        const aDark = pA.lum < 150;
        const bDark = pB.lum < 150;

        if (aDark && bDark) {
          // Vertical stem crossing the line — interpolate stroke smoothly
          for (let y = yA; y <= yB; y++) {
            const t = (y - yA) / span;
            const idx = (y * width + x) * 4;
            data[idx] = Math.round(pA.r * (1 - t) + pB.r * t);
            data[idx + 1] = Math.round(pA.g * (1 - t) + pB.g * t);
            data[idx + 2] = Math.round(pA.b * (1 - t) + pB.b * t);
          }
        } else if (!aDark && !bDark) {
          // Background (white or DRAFT watermark gray) on both sides — preserve background seamlessly
          for (let y = yA; y <= yB; y++) {
            const t = (y - yA) / span;
            const idx = (y * width + x) * 4;
            data[idx] = Math.round(pA.r * (1 - t) + pB.r * t);
            data[idx + 1] = Math.round(pA.g * (1 - t) + pB.g * t);
            data[idx + 2] = Math.round(pA.b * (1 - t) + pB.b * t);
          }
        } else {
          // One side is dark glyph edge, other side is background
          const bg = aDark ? pB : pA;
          const fg = aDark ? pA : pB;
          for (let y = yA; y <= yB; y++) {
            const distFromDark = aDark ? y - yA : yB - y;
            const idx = (y * width + x) * 4;
            if (distFromDark === 0) {
              // Softly preserve 1px glyph edge
              data[idx] = Math.round(fg.r * 0.65 + bg.r * 0.35);
              data[idx + 1] = Math.round(fg.g * 0.65 + bg.g * 0.35);
              data[idx + 2] = Math.round(fg.b * 0.65 + bg.b * 0.35);
            } else {
              data[idx] = bg.r;
              data[idx + 1] = bg.g;
              data[idx + 2] = bg.b;
            }
          }
        }
      }
    }

    return out;
  }

  async function replaceRasterPageInPdf(pdfDoc, pageIndex, cleanedCanvas) {
    const oldPage = pdfDoc.getPage(pageIndex);
    const { width, height } = oldPage.getSize();
    const blob = await new Promise((resolve) => cleanedCanvas.toBlob(resolve, 'image/jpeg', 0.93));
    const jpgBytes = new Uint8Array(await blob.arrayBuffer());
    const jpgImage = await pdfDoc.embedJpg(jpgBytes);

    const newPage = pdfDoc.insertPage(pageIndex, [width, height]);
    newPage.drawImage(jpgImage, { x: 0, y: 0, width, height });
    pdfDoc.removePage(pageIndex + 1);
  }

  global.RasterCleaner = {
    getRenderScale,
    renderPageToCanvas,
    detectRasterStrikethroughs,
    cleanRasterImageData,
    replaceRasterPageInPdf,
  };
})(window);
