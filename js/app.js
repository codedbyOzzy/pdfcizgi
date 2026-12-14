(function () {
  'use strict';

  pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';

  const state = {
    fileName: '',
    rawBytes: null,
    pdfJsDoc: null,
    numPages: 0,
    pages: [], // { index, type: 'vector'|'raster', selected, vectorCount, vectorSegments, rasterScale, rasterWidth, rasterHeight, rasterRegions, rasterSegments, thumbUrl }
    activePageIndex: 0,
    viewMode: 'highlight', // 'highlight' | 'before' | 'after'
    zoom: null, // null = fit width
    vectorMode: 'smart', // 'smart' | 'aggressive'
    rasterSensitivity: 2,
    drawBoxMode: false,
    rasterCache: new Map(), // pageIndex -> { scale, width, height, origImageData, cleanImageData, segments }
    afterVectorCache: new Map(), // key -> pdfJsPage proxy rendered from single-page temp doc
  };

  // DOM Elements
  const uploadScreen = document.getElementById('uploadScreen');
  const workspaceScreen = document.getElementById('workspaceScreen');
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const btnPickFile = document.getElementById('btnPickFile');
  const btnNewFile = document.getElementById('btnNewFile');

  const fileNameLabel = document.getElementById('fileNameLabel');
  const fileSummaryLabel = document.getElementById('fileSummaryLabel');
  const pageListEl = document.getElementById('pageList');
  const btnSelectDetected = document.getElementById('btnSelectDetected');
  const btnSelectAll = document.getElementById('btnSelectAll');
  const btnSelectNone = document.getElementById('btnSelectNone');

  const segBtns = Array.from(document.querySelectorAll('.seg-btn'));
  const vectorOptionsGroup = document.getElementById('vectorOptionsGroup');
  const vectorModeSelect = document.getElementById('vectorModeSelect');
  const rasterOptionsGroup = document.getElementById('rasterOptionsGroup');
  const rasterSensSelect = document.getElementById('rasterSensSelect');
  const btnDrawBox = document.getElementById('btnDrawBox');
  const btnClearBoxes = document.getElementById('btnClearBoxes');
  const rasterHintBar = document.getElementById('rasterHintBar');

  const btnZoomOut = document.getElementById('btnZoomOut');
  const btnZoomIn = document.getElementById('btnZoomIn');
  const btnZoomFit = document.getElementById('btnZoomFit');
  const zoomLabel = document.getElementById('zoomLabel');
  const btnCleanDownload = document.getElementById('btnCleanDownload');

  const canvasViewport = document.getElementById('canvasViewport');
  const canvasStage = document.getElementById('canvasStage');
  const previewCanvas = document.getElementById('previewCanvas');
  const overlayCanvas = document.getElementById('overlayCanvas');

  const loadingOverlay = document.getElementById('loadingOverlay');
  const loadingText = document.getElementById('loadingText');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg, type = 'info') {
    toastEl.textContent = msg;
    toastEl.className = `toast ${type}`;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 5000);
  }

  function setLoading(show, text = 'İşleniyor...') {
    loadingText.textContent = text;
    loadingOverlay.classList.toggle('hidden', !show);
  }

  // Upload events
  btnPickFile.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) handleFile(file);
    fileInput.value = '';
  });

  btnNewFile.addEventListener('click', () => {
    resetState();
    workspaceScreen.classList.add('hidden');
    btnNewFile.classList.add('hidden');
    uploadScreen.classList.remove('hidden');
  });

  function resetState() {
    state.fileName = '';
    state.rawBytes = null;
    if (state.pdfJsDoc) {
      try { state.pdfJsDoc.destroy(); } catch (_) {}
    }
    state.pdfJsDoc = null;
    state.numPages = 0;
    state.pages = [];
    state.activePageIndex = 0;
    state.viewMode = 'highlight';
    state.zoom = null;
    state.drawBoxMode = false;
    state.rasterCache.clear();
    state.afterVectorCache.clear();
  }

  async function handleFile(file) {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      showToast('Lütfen geçerli bir PDF dosyası seçin.', 'error');
      return;
    }

    resetState();
    setLoading(true, 'PDF okunuyor ve sayfalar analiz ediliyor...');

    try {
      const buf = await file.arrayBuffer();
      state.rawBytes = new Uint8Array(buf);
      state.fileName = file.name;

      // Pass cloned buffer to pdf.js so rawBytes stays intact for pdf-lib
      const loadingTask = pdfjsLib.getDocument({ data: state.rawBytes.slice() });
      state.pdfJsDoc = await loadingTask.promise;
      state.numPages = state.pdfJsDoc.numPages;

      const pdfDoc = await PDFLib.PDFDocument.load(state.rawBytes, { ignoreEncryption: true });

      state.pages = [];
      for (let i = 0; i < state.numPages; i++) {
        setLoading(true, `Sayfa ${i + 1} / ${state.numPages} analiz ediliyor...`);
        const pdfJsPage = await state.pdfJsDoc.getPage(i + 1);
        const vecRes = await VectorCleaner.analyzeVectorPage(pdfDoc, state.pdfJsDoc, i, {
          aggressive: state.vectorMode === 'aggressive',
        });

        const isRaster = vecRes.textItemCount < 10;
        const thumbUrl = await renderThumbnail(pdfJsPage);

        let pageInfo = {
          index: i,
          type: isRaster ? 'raster' : 'vector',
          selected: false,
          vectorCount: vecRes.removedCount,
          vectorSegments: vecRes.segments,
          rasterRegions: [],
          rasterSegments: [],
          rasterCount: 0,
          thumbUrl,
        };

        if (isRaster) {
          const vp1 = pdfJsPage.getViewport({ scale: 1.0 });
          const rScale = RasterCleaner.getRenderScale(vp1);
          const rendered = await RasterCleaner.renderPageToCanvas(pdfJsPage, rScale);
          const origImageData = rendered.ctx.getImageData(0, 0, rendered.width, rendered.height);
          const rSegs = RasterCleaner.detectRasterStrikethroughs(origImageData, rScale, {
            sensitivity: state.rasterSensitivity,
            regions: null,
          });
          pageInfo.rasterCount = rSegs.length;
          pageInfo.rasterSegments = rSegs;
          pageInfo.selected = rSegs.length > 0;
          state.rasterCache.set(i, {
            scale: rScale,
            width: rendered.width,
            height: rendered.height,
            origImageData,
            cleanImageData: null,
            segments: rSegs,
          });
        } else {
          pageInfo.selected = vecRes.removedCount > 0;
        }

        state.pages.push(pageInfo);
      }

      // Select first page with detected lines, else page 0
      const firstHit = state.pages.find((p) => (p.type === 'vector' ? p.vectorCount : p.rasterCount) > 0);
      state.activePageIndex = firstHit ? firstHit.index : 0;

      uploadScreen.classList.add('hidden');
      workspaceScreen.classList.remove('hidden');
      btnNewFile.classList.remove('hidden');

      updateSidebar();
      await renderActivePage();
    } catch (err) {
      console.error(err);
      showToast('PDF yüklenirken hata oluştu: ' + (err.message || err), 'error');
    } finally {
      setLoading(false);
    }
  }

  async function renderThumbnail(pdfJsPage) {
    const vp = pdfJsPage.getViewport({ scale: 0.22 });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await pdfJsPage.render({ canvasContext: ctx, viewport: vp }).promise;
    return c.toDataURL('image/png');
  }

  function getPageCountBadge(pageInfo) {
    return pageInfo.type === 'vector' ? pageInfo.vectorCount : pageInfo.rasterCount;
  }

  function updateSummaryLabel() {
    const totalDetected = state.pages.reduce((acc, p) => acc + getPageCountBadge(p), 0);
    const selectedPages = state.pages.filter((p) => p.selected).length;
    fileNameLabel.textContent = state.fileName;
    fileNameLabel.title = state.fileName;
    fileSummaryLabel.textContent = `${state.numPages} sayfa · ${totalDetected} çizgi tespit edildi · ${selectedPages} sayfa seçili`;
  }

  function updateSidebar() {
    updateSummaryLabel();
    pageListEl.innerHTML = '';

    for (const p of state.pages) {
      const card = document.createElement('div');
      card.className = 'page-card' + (p.index === state.activePageIndex ? ' active' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = p.selected;
      cb.setAttribute('aria-label', `Sayfa ${p.index + 1} seç`);
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => {
        p.selected = cb.checked;
        updateSummaryLabel();
      });

      const img = document.createElement('img');
      img.className = 'page-thumb';
      img.src = p.thumbUrl;
      img.alt = `Sayfa ${p.index + 1}`;

      const info = document.createElement('div');
      info.className = 'page-info';

      const title = document.createElement('div');
      title.className = 'page-title';
      title.textContent = `Sayfa ${p.index + 1}`;

      const badges = document.createElement('div');
      badges.className = 'page-badges';

      const typeBadge = document.createElement('span');
      typeBadge.className = 'badge ' + (p.type === 'vector' ? 'badge-vector' : 'badge-raster');
      typeBadge.textContent = p.type === 'vector' ? 'Vektörel' : 'Görsel';
      badges.appendChild(typeBadge);

      const cnt = getPageCountBadge(p);
      const cntBadge = document.createElement('span');
      cntBadge.className = 'badge ' + (cnt > 0 ? 'badge-found' : 'badge-clean');
      cntBadge.textContent = cnt > 0 ? (p.type === 'vector' ? `${cnt} çizgi` : `${cnt} satır`) : 'Temiz';
      badges.appendChild(cntBadge);

      info.appendChild(title);
      info.appendChild(badges);

      card.appendChild(cb);
      card.appendChild(img);
      card.appendChild(info);

      card.addEventListener('click', () => {
        if (state.activePageIndex !== p.index) {
          state.activePageIndex = p.index;
          state.drawBoxMode = false;
          updateSidebar();
          renderActivePage();
        }
      });

      pageListEl.appendChild(card);
    }
  }

  // Selection shortcuts
  btnSelectDetected.addEventListener('click', () => {
    for (const p of state.pages) p.selected = getPageCountBadge(p) > 0;
    updateSidebar();
  });
  btnSelectAll.addEventListener('click', () => {
    for (const p of state.pages) p.selected = true;
    updateSidebar();
  });
  btnSelectNone.addEventListener('click', () => {
    for (const p of state.pages) p.selected = false;
    updateSidebar();
  });

  // View mode buttons
  for (const btn of segBtns) {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      for (const b of segBtns) b.classList.toggle('active', b === btn);
      renderActivePage();
    });
  }

  // Vector mode change
  vectorModeSelect.addEventListener('change', async () => {
    state.vectorMode = vectorModeSelect.value;
    state.afterVectorCache.clear();
    setLoading(true, 'Vektörel sayfalar yeniden analiz ediliyor...');
    try {
      const pdfDoc = await PDFLib.PDFDocument.load(state.rawBytes, { ignoreEncryption: true });
      for (const p of state.pages) {
        if (p.type === 'vector') {
          const res = await VectorCleaner.analyzeVectorPage(pdfDoc, state.pdfJsDoc, p.index, {
            aggressive: state.vectorMode === 'aggressive',
          });
          p.vectorCount = res.removedCount;
          p.vectorSegments = res.segments;
        }
      }
      updateSidebar();
      await renderActivePage();
    } finally {
      setLoading(false);
    }
  });

  // Raster options
  rasterSensSelect.addEventListener('change', () => {
    state.rasterSensitivity = parseInt(rasterSensSelect.value, 10) || 2;
    reanalyzeRasterPage(state.activePageIndex);
  });

  btnDrawBox.addEventListener('click', () => {
    state.drawBoxMode = !state.drawBoxMode;
    btnDrawBox.classList.toggle('active', state.drawBoxMode);
    canvasStage.classList.toggle('drawing-mode', state.drawBoxMode);
    if (state.drawBoxMode) {
      state.viewMode = 'highlight';
      for (const b of segBtns) b.classList.toggle('active', b.dataset.view === 'highlight');
      renderActivePage();
      showToast('Temizlemek istediğiniz alanın üzerine fare ile kutu çizin.', 'info');
    }
  });

  btnClearBoxes.addEventListener('click', () => {
    const p = state.pages[state.activePageIndex];
    if (p && p.type === 'raster') {
      p.rasterRegions = [];
      reanalyzeRasterPage(p.index);
    }
  });

  function reanalyzeRasterPage(pageIndex) {
    const p = state.pages[pageIndex];
    const cache = state.rasterCache.get(pageIndex);
    if (!p || !cache) return;
    const segs = RasterCleaner.detectRasterStrikethroughs(cache.origImageData, cache.scale, {
      sensitivity: state.rasterSensitivity,
      regions: p.rasterRegions.length > 0 ? p.rasterRegions : null,
    });
    cache.segments = segs;
    cache.cleanImageData = null;
    p.rasterSegments = segs;
    p.rasterCount = segs.length;
    if (segs.length > 0) p.selected = true;
    updateSidebar();
    renderActivePage();
  }

  // Zoom controls
  btnZoomOut.addEventListener('click', () => {
    const cur = state.zoom || getFitScale();
    state.zoom = Math.max(0.4, +(cur - 0.2).toFixed(2));
    renderActivePage();
  });
  btnZoomIn.addEventListener('click', () => {
    const cur = state.zoom || getFitScale();
    state.zoom = Math.min(3.0, +(cur + 0.2).toFixed(2));
    renderActivePage();
  });
  btnZoomFit.addEventListener('click', () => {
    state.zoom = null;
    renderActivePage();
  });

  let lastViewport1x = null;
  function getFitScale() {
    if (!lastViewport1x) return 1.0;
    const availW = Math.max(320, canvasViewport.clientWidth - 56);
    return Math.min(2.0, Math.max(0.4, availW / lastViewport1x.width));
  }

  async function renderActivePage() {
    if (!state.pdfJsDoc || state.pages.length === 0) return;
    const pInfo = state.pages[state.activePageIndex];

    // Toggle toolbar options for page type
    vectorOptionsGroup.classList.toggle('hidden', pInfo.type !== 'vector');
    rasterOptionsGroup.classList.toggle('hidden', pInfo.type !== 'raster');
    rasterHintBar.classList.toggle('hidden', pInfo.type !== 'raster');
    btnDrawBox.classList.toggle('active', state.drawBoxMode && pInfo.type === 'raster');
    canvasStage.classList.toggle('drawing-mode', state.drawBoxMode && pInfo.type === 'raster');
    btnClearBoxes.classList.toggle('hidden', !(pInfo.type === 'raster' && pInfo.rasterRegions.length > 0));

    const pdfJsPage = await state.pdfJsDoc.getPage(pInfo.index + 1);
    const vp1 = pdfJsPage.getViewport({ scale: 1.0 });
    lastViewport1x = vp1;

    const displayScale = state.zoom || getFitScale();
    zoomLabel.textContent = state.zoom ? `${Math.round(displayScale * 100)}%` : 'Sığdır';

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vpDisplay = pdfJsPage.getViewport({ scale: displayScale * dpr });
    const cssW = Math.round(vp1.width * displayScale);
    const cssH = Math.round(vp1.height * displayScale);

    previewCanvas.width = Math.round(vpDisplay.width);
    previewCanvas.height = Math.round(vpDisplay.height);
    previewCanvas.style.width = `${cssW}px`;
    previewCanvas.style.height = `${cssH}px`;

    overlayCanvas.width = cssW;
    overlayCanvas.height = cssH;
    overlayCanvas.style.width = `${cssW}px`;
    overlayCanvas.style.height = `${cssH}px`;

    const pCtx = previewCanvas.getContext('2d');
    pCtx.fillStyle = '#fff';
    pCtx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);

    if (pInfo.type === 'raster' && state.viewMode === 'after') {
      const cache = state.rasterCache.get(pInfo.index);
      if (cache) {
        if (!cache.cleanImageData) {
          cache.cleanImageData = RasterCleaner.cleanRasterImageData(cache.origImageData, cache.segments);
        }
        const tmp = document.createElement('canvas');
        tmp.width = cache.width;
        tmp.height = cache.height;
        tmp.getContext('2d').putImageData(cache.cleanImageData, 0, 0);
        pCtx.drawImage(tmp, 0, 0, previewCanvas.width, previewCanvas.height);
      }
    } else if (pInfo.type === 'vector' && state.viewMode === 'after') {
      const cacheKey = `${pInfo.index}:${state.vectorMode}`;
      let afterPage = state.afterVectorCache.get(cacheKey);
      if (!afterPage) {
        const singleDoc = await PDFLib.PDFDocument.create();
        const srcDoc = await PDFLib.PDFDocument.load(state.rawBytes, { ignoreEncryption: true });
        const [copied] = await singleDoc.copyPages(srcDoc, [pInfo.index]);
        singleDoc.addPage(copied);
        const tempBytes = await singleDoc.save();
        const tempJsDoc = await pdfjsLib.getDocument({ data: tempBytes.slice() }).promise;
        await VectorCleaner.cleanVectorPage(singleDoc, tempJsDoc, 0, {
          aggressive: state.vectorMode === 'aggressive',
        });
        await tempJsDoc.destroy();
        const cleanedSingleBytes = await singleDoc.save();
        const cleanJsDoc = await pdfjsLib.getDocument({ data: cleanedSingleBytes }).promise;
        afterPage = await cleanJsDoc.getPage(1);
        state.afterVectorCache.set(cacheKey, afterPage);
      }
      const afterVp = afterPage.getViewport({ scale: displayScale * dpr });
      await afterPage.render({ canvasContext: pCtx, viewport: afterVp }).promise;
    } else {
      await pdfJsPage.render({ canvasContext: pCtx, viewport: vpDisplay }).promise;
    }

    drawOverlay(pInfo, vp1, displayScale);
  }

  function drawOverlay(pInfo, vp1, displayScale, dragRect = null) {
    const oCtx = overlayCanvas.getContext('2d');
    oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    if (state.viewMode !== 'highlight' && !dragRect && !(pInfo.type === 'raster' && state.drawBoxMode)) {
      return;
    }

    if (state.viewMode === 'highlight') {
      if (pInfo.type === 'vector') {
        const vpDisplay = vp1.clone({ scale: displayScale });
        oCtx.fillStyle = 'rgba(220, 38, 38, 0.25)';
        oCtx.strokeStyle = 'rgba(220, 38, 38, 0.85)';
        oCtx.lineWidth = 1;
        for (const seg of pInfo.vectorSegments) {
          const rect = vpDisplay.convertToViewportRectangle([seg.x0, seg.y0, seg.x1, seg.y1]);
          const rx = Math.min(rect[0], rect[2]);
          const ry = Math.min(rect[1], rect[3]);
          const rw = Math.max(2, Math.abs(rect[2] - rect[0]));
          const rh = Math.max(4, Math.abs(rect[3] - rect[1]));
          oCtx.fillRect(rx, ry, rw, rh);
          oCtx.strokeRect(rx, ry, rw, rh);
        }
      } else {
        const cache = state.rasterCache.get(pInfo.index);
        if (cache) {
          const factor = overlayCanvas.width / cache.width;
          oCtx.fillStyle = 'rgba(220, 38, 38, 0.24)';
          oCtx.strokeStyle = 'rgba(220, 38, 38, 0.85)';
          oCtx.lineWidth = 1;
          for (const seg of cache.segments) {
            const x = seg.x0 * factor;
            const y = (seg.yTop - 1) * factor;
            const w = (seg.x1 - seg.x0 + 1) * factor;
            const h = Math.max(4, (seg.yBot - seg.yTop + 3) * factor);
            oCtx.fillRect(x, y, w, h);
            oCtx.strokeRect(x, y, w, h);
          }

          if (pInfo.rasterRegions.length > 0) {
            oCtx.strokeStyle = '#2563eb';
            oCtx.lineWidth = 2;
            oCtx.setLineDash([6, 4]);
            for (const reg of pInfo.rasterRegions) {
              oCtx.strokeRect(
                reg.x0 * factor,
                reg.y0 * factor,
                (reg.x1 - reg.x0) * factor,
                (reg.y1 - reg.y0) * factor
              );
            }
            oCtx.setLineDash([]);
          }
        }
      }
    }

    if (dragRect) {
      oCtx.fillStyle = 'rgba(37, 99, 235, 0.14)';
      oCtx.strokeStyle = '#2563eb';
      oCtx.lineWidth = 2;
      oCtx.fillRect(dragRect.x, dragRect.y, dragRect.w, dragRect.h);
      oCtx.strokeRect(dragRect.x, dragRect.y, dragRect.w, dragRect.h);
    }
  }

  // Interactive box drawing for raster pages
  let dragStart = null;
  overlayCanvas.addEventListener('mousedown', (e) => {
    if (!state.drawBoxMode) return;
    const pInfo = state.pages[state.activePageIndex];
    if (!pInfo || pInfo.type !== 'raster') return;
    const rect = overlayCanvas.getBoundingClientRect();
    dragStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragStart) return;
    const pInfo = state.pages[state.activePageIndex];
    const rect = overlayCanvas.getBoundingClientRect();
    const curX = Math.max(0, Math.min(overlayCanvas.width, e.clientX - rect.left));
    const curY = Math.max(0, Math.min(overlayCanvas.height, e.clientY - rect.top));
    const dragRect = {
      x: Math.min(dragStart.x, curX),
      y: Math.min(dragStart.y, curY),
      w: Math.abs(curX - dragStart.x),
      h: Math.abs(curY - dragStart.y),
    };
    drawOverlay(pInfo, lastViewport1x, state.zoom || getFitScale(), dragRect);
  });

  window.addEventListener('mouseup', (e) => {
    if (!dragStart) return;
    const pInfo = state.pages[state.activePageIndex];
    const cache = state.rasterCache.get(pInfo.index);
    const rect = overlayCanvas.getBoundingClientRect();
    const curX = Math.max(0, Math.min(overlayCanvas.width, e.clientX - rect.left));
    const curY = Math.max(0, Math.min(overlayCanvas.height, e.clientY - rect.top));
    const x0 = Math.min(dragStart.x, curX);
    const y0 = Math.min(dragStart.y, curY);
    const w = Math.abs(curX - dragStart.x);
    const h = Math.abs(curY - dragStart.y);
    dragStart = null;

    if (cache && w >= 12 && h >= 8) {
      const factor = cache.width / overlayCanvas.width;
      pInfo.rasterRegions.push({
        x0: x0 * factor,
        y0: y0 * factor,
        x1: (x0 + w) * factor,
        y1: (y0 + h) * factor,
      });
      reanalyzeRasterPage(pInfo.index);
    } else {
      renderActivePage();
    }
  });

  // Clean & Download
  btnCleanDownload.addEventListener('click', async () => {
    const selected = state.pages.filter((p) => p.selected);
    if (selected.length === 0) {
      showToast('Lütfen temizlenecek en az bir sayfa seçin.', 'error');
      return;
    }

    setLoading(true, 'Temiz PDF hazırlanıyor...');
    try {
      const pdfDoc = await PDFLib.PDFDocument.load(state.rawBytes, { ignoreEncryption: true });
      let totalCleaned = 0;

      for (const pInfo of selected) {
        setLoading(true, `Sayfa ${pInfo.index + 1} temizleniyor...`);
        if (pInfo.type === 'vector') {
          const res = await VectorCleaner.cleanVectorPage(pdfDoc, state.pdfJsDoc, pInfo.index, {
            aggressive: state.vectorMode === 'aggressive',
          });
          totalCleaned += res.removedCount;
        } else {
          const cache = state.rasterCache.get(pInfo.index);
          if (cache && cache.segments.length > 0) {
            if (!cache.cleanImageData) {
              cache.cleanImageData = RasterCleaner.cleanRasterImageData(cache.origImageData, cache.segments);
            }
            const outCanvas = document.createElement('canvas');
            outCanvas.width = cache.width;
            outCanvas.height = cache.height;
            outCanvas.getContext('2d').putImageData(cache.cleanImageData, 0, 0);
            await RasterCleaner.replaceRasterPageInPdf(pdfDoc, pInfo.index, outCanvas);
            totalCleaned += cache.segments.length;
          }
        }
      }

      const outBytes = await pdfDoc.save();
      const outName = state.fileName.replace(/\.pdf$/i, '') + '_temiz.pdf';
      const blob = new Blob([outBytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);

      showToast(
        `Tamamlandı: ${selected.length} sayfadan ${totalCleaned} çizgi/satır kaldırıldı — "${outName}" indirildi.`,
        'success'
      );
    } catch (err) {
      console.error(err);
      showToast('PDF oluşturulurken hata: ' + (err.message || err), 'error');
    } finally {
      setLoading(false);
    }
  });
})();
