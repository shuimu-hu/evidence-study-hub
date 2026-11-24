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

export async function readPdf(file, { signal, onPage }) {
  const pdfjs = await import("/pdfjs/pdf.mjs");
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.mjs";
  const task = pdfjs.getDocument({
    data,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    useWasm: false,
  });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const document = await task.promise;
    const paragraphs = [];
    let emptyPages = 0;
    for (let number = 1; number <= document.numPages; number++) {
      signal.throwIfAborted();
      onPage(number, document.numPages);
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
    return { paragraphs, emptyPages };
  } finally {
    signal.removeEventListener("abort", abort);
    if (!signal.aborted) await task.destroy();
  }
}
