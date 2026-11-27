const maxParagraphLength = 16_000;

function splitPage(text) {
  const parts = [];
  while (text.length > maxParagraphLength) {
    let end = text.lastIndexOf("\n", maxParagraphLength);
    if (end < maxParagraphLength / 2) end = text.lastIndexOf(" ", maxParagraphLength);
    if (end < maxParagraphLength / 2) end = maxParagraphLength;
    const beforeBoundary = text.charCodeAt(end - 1);
    if (beforeBoundary >= 0xd800 && beforeBoundary <= 0xdbff) end--;
    parts.push(text.slice(0, end).trim());
    text = text.slice(end).trimStart();
  }
  if (text) parts.push(text);
  return parts;
}

export async function readPdf(file, { signal, onPage, keepDoc = false } = {}) {
  const pdfjs = await import("/pdfjs/pdf.mjs");
  const data = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.mjs";
  const task = pdfjs.getDocument({
    data,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    useWasm: false,
  });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const document = await task.promise;
    const paragraphs = [];
    let emptyPages = 0;
    for (let number = 1; number <= document.numPages; number++) {
      signal?.throwIfAborted();
      onPage?.(number, document.numPages);
      const page = await document.getPage(number);
      const content = await page.getTextContent({ disableNormalization: true });
      page.cleanup();
      const text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("").trim();
      if (!text) {
        emptyPages++;
        continue;
      }
      const parts = splitPage(text);
      for (const [index, part] of parts.entries()) {
        const suffix = parts.length > 1 ? ` · 片段 ${index + 1}` : "";
        paragraphs.push({ id: `pdf-${number}-${index + 1}`, label: `PDF 第 ${number} 页${suffix}`, text: part });
      }
    }
    // keepDoc：仅在内存保留轻量句柄供「查看原页」Canvas 对照，绝不写入 localStorage；
    // 调用方负责在切换文档时调用 releasePdfDoc 释放。
    return { paragraphs, emptyPages, pdfDoc: keepDoc && !signal?.aborted ? document : null };
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!signal?.aborted && !keepDoc) await task.destroy();
  }
}

export function releasePdfDoc(doc) {
  if (!doc) return;
  try { void doc.destroy().catch(() => {}); } catch { /* 已释放 */ }
}

// 渲染指定物理页到 canvas（供依据核查「PDF 原页视觉对照」面板）
export async function renderPdfPage(doc, pageNumber, canvas, scale = 1.4) {
  const page = await doc.getPage(pageNumber);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = Math.floor(viewport.width) + "px";
  canvas.style.height = Math.floor(viewport.height) + "px";
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
  page.cleanup();
  return { numPages: doc.numPages, width: canvas.width, height: canvas.height };
}
