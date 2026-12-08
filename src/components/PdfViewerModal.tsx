import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  extractGoogleDocsPreviewUrl,
  getGoogleDriveFileId,
  getOfflineMedia,
  getPdfViewerUrl,
  getSafeDownloadUrl,
  normalizeMediaUrl,
  resolveDownloadProxyUrl,
  resolveStreamUrl,
  saveOfflineBlobForClass,
  saveToInternalDirectoryIfPermitted,
  triggerBrowserSave,
} from '../lib/offlineStorage';
import {
  downloadRemoteFileToCapacitorPublicStorage,
  isCapacitorNative,
  readNativePdfAsBlob,
} from '../lib/capacitorScanner';
import { isNoorNativeStorageAvailable } from '../lib/noorStoragePlugin';
import {
  getDirectDownloadSpec,
  openExternalDownloadUrl,
} from '../lib/googleDriveMedia';
import { PdfReaderViewport } from './PdfReaderViewport';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

interface PdfViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  itemId: string;
  pdfUrl: string;
  localPdfUri?: string;
  onOfflineCached?: (info: {
    itemId: string;
    fileSizeBytes: number;
    hasLocalVideo: boolean;
    hasLocalPdf: boolean;
    localPdfUri?: string;
    matchedFileName?: string;
  }) => void;
}

interface LoadProgress {
  loaded: number;
  total: number;
}

async function blobStartsWithPdfHeader(blob: Blob): Promise<boolean> {
  if (blob.size < 5) return false;
  try {
    const slice = blob.slice(0, Math.min(2048, blob.size));
    const bytes = new Uint8Array(await slice.arrayBuffer());
    for (let i = 0; i <= bytes.length - 5; i++) {
      if (
        bytes[i] === 0x25 && // %
        bytes[i + 1] === 0x50 && // P
        bytes[i + 2] === 0x44 && // D
        bytes[i + 3] === 0x46 && // F
        bytes[i + 4] === 0x2d // -
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function formatMB(bytes: number): string {
  if (!bytes || bytes <= 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function computeInitialContainerWidth(): number {
  if (typeof window === 'undefined') return 600;
  return Math.max(280, Math.min((window.innerWidth || 400) - 24, 860));
}

async function ensureFakeWorkerLoadedIfNeeded(): Promise<void> {
  const g = globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } };
  if (g.pdfjsWorker?.WorkerMessageHandler) return;
  try {
    const workerModulePath = '/pdf.worker.min.mjs';
    const mod = (await import(/* @vite-ignore */ workerModulePath)) as {
      WorkerMessageHandler?: unknown;
    };
    if (mod?.WorkerMessageHandler && !g.pdfjsWorker) {
      g.pdfjsWorker = { WorkerMessageHandler: mod.WorkerMessageHandler };
    }
  } catch {
    // Ignore if worker import cannot run on main thread
  }
}

export const PdfViewerModal: React.FC<PdfViewerModalProps> = ({
  isOpen,
  onClose,
  title,
  itemId,
  pdfUrl,
  localPdfUri,
  onOfflineCached,
}) => {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);

  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [defaultAspect, setDefaultAspect] = useState(1.34);
  const [containerWidth, setContainerWidth] = useState<number>(computeInitialContainerWidth);

  const [viewerMode, setViewerMode] = useState<'pdfjs' | 'iframe'>('pdfjs');
  const [iframeUrl, setIframeUrl] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState<LoadProgress | null>(null);
  const [parsingDoc, setParsingDoc] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [savingPdf, setSavingPdf] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const scroller = scrollWrapRef.current;
      const rawW = scroller && scroller.clientWidth > 60 ? scroller.clientWidth : window.innerWidth;
      if (rawW > 0) {
        setContainerWidth(Math.max(280, Math.min(rawW - 24, 860)));
      }
    };
    measure();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && scrollWrapRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(scrollWrapRef.current);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!pdfBlob) {
      setBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(pdfBlob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [pdfBlob]);

  // Load PDF bytes from IndexedDB offline store or server proxy, with automatic Drive/Web viewer fallback
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const controller = new AbortController();

    async function readBlobWithProgress(res: Response): Promise<Blob> {
      const totalHeader = Number(res.headers.get('content-length') || '0');
      const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

      if (!res.body) {
        const raw = await res.blob();
        return raw.type === 'application/pdf' ? raw : new Blob([raw], { type: 'application/pdf' });
      }

      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let loaded = 0;
      let lastEmit = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          const now = Date.now();
          if (!cancelled && now - lastEmit >= 90) {
            lastEmit = now;
            setLoadProgress({ loaded, total });
          }
        }
      }
      if (!cancelled) {
        setLoadProgress({ loaded, total: total || loaded });
      }
      return new Blob(chunks, { type: 'application/pdf' });
    }

    function activateDriveOrWebFallback(
      previewCandidate: string | null,
      noticeText: string
    ): boolean {
      if (!previewCandidate) return false;
      if (!cancelled) {
        setIframeUrl(previewCandidate);
        setViewerMode('iframe');
        setFallbackNotice(noticeText);
        setErrorMsg(null);
        setLoading(false);
        setParsingDoc(false);
      }
      return true;
    }

    async function loadPdfData() {
      setLoading(true);
      setLoadProgress(null);
      setErrorMsg(null);
      setFallbackNotice(null);
      setViewerMode('pdfjs');
      setIframeUrl(null);
      setPdfBlob(null);
      setPdfDoc(null);
      setPageCount(0);

      if (localPdfUri) {
        try {
          const nativeBlob = await readNativePdfAsBlob(localPdfUri);
          if (nativeBlob && !cancelled && (await blobStartsWithPdfHeader(nativeBlob))) {
            setPdfBlob(nativeBlob);
            setLoading(false);
            onOfflineCached?.({
              itemId,
              fileSizeBytes: nativeBlob.size,
              hasLocalVideo: false,
              hasLocalPdf: true,
            });
            return;
          }
        } catch {
          // Fall back to IndexedDB or network
        }
      }

      try {
        const offline = await getOfflineMedia(itemId);
        if (offline?.pdfBlob && !cancelled) {
          if (await blobStartsWithPdfHeader(offline.pdfBlob)) {
            const safeBlob =
              offline.pdfBlob.type === 'application/pdf'
                ? offline.pdfBlob
                : new Blob([offline.pdfBlob], { type: 'application/pdf' });
            setPdfBlob(safeBlob);
            setLoading(false);
            onOfflineCached?.({
              itemId,
              fileSizeBytes: offline.fileSizeBytes || safeBlob.size,
              hasLocalVideo: Boolean(offline.videoBlob && offline.videoBlob.size > 0),
              hasLocalPdf: true,
            });
            return;
          }
        }
      } catch {
        // Ignore IDB read issue and fall back to network fetch
      }

      const normalized = normalizeMediaUrl(pdfUrl);
      const pdfSpec = getDirectDownloadSpec(pdfUrl, title, 'pdf');
      const safeDownload = pdfSpec.primaryUrl || getSafeDownloadUrl(pdfUrl);
      if (!normalized || (!safeDownload && !normalized.startsWith('blob:') && !normalized.startsWith('data:'))) {
        if (!cancelled) {
          setErrorMsg('PDF লিংকটি সঠিক নয় বা পাওয়া যায়নি।');
          setLoading(false);
        }
        return;
      }

      const drivePreviewCandidate = getPdfViewerUrl(normalized) || extractGoogleDocsPreviewUrl(normalized);
      const fetchTarget = isCapacitorNative()
        ? (pdfSpec.primaryUrl || normalized)
        : resolveStreamUrl(normalized, 'pdf');

      try {
        const res = await fetch(fetchTarget, { signal: controller.signal });
        if (!res.ok) {
          // Try direct fallback URL before opening Drive preview
          const directFallback =
            pdfSpec.fallbackUrl || (/^https?:\/\//i.test(normalized) && !getGoogleDriveFileId(normalized) ? normalized : null);
          if (directFallback) {
            try {
              const directRes = await fetch(directFallback, { signal: controller.signal });
              if (directRes.ok) {
                const directCt = (directRes.headers.get('content-type') || '').toLowerCase();
                if (!directCt.includes('text/html')) {
                  const directBlob = await readBlobWithProgress(directRes);
                  if (await blobStartsWithPdfHeader(directBlob)) {
                    saveOfflineBlobForClass({
                      itemId,
                      videoName: title,
                      pdfUrl,
                      pdfBlob: directBlob,
                    })
                      .then(async (entry) => {
                        let localSavedUri: string | undefined;
                        if (isCapacitorNative() && !localPdfUri) {
                          const dev = await saveToInternalDirectoryIfPermitted(
                            pdfSpec.filename,
                            undefined,
                            directBlob
                          ).catch(() => null);
                          localSavedUri = dev?.localPdfUri;
                        }
                        onOfflineCached?.({
                          itemId,
                          fileSizeBytes: entry.fileSizeBytes,
                          hasLocalVideo: Boolean(entry.videoBlob),
                          hasLocalPdf: Boolean(entry.pdfBlob || localSavedUri),
                          localPdfUri: localSavedUri,
                          matchedFileName: localSavedUri ? pdfSpec.filename : undefined,
                        });
                      })
                      .catch(() => {});
                    if (!cancelled) {
                      setPdfBlob(directBlob);
                      setLoading(false);
                    }
                    return;
                  }
                }
              }
            } catch {
              // Ignore CORS/network error
            }
          }

          let serverMsg = '';
          let serverPreviewUrl: string | null = null;
          try {
            const rawErr = await res.text();
            if (rawErr) {
              const j = JSON.parse(rawErr) as { error?: string; previewUrl?: string };
              if (j?.error) serverMsg = j.error;
              if (j?.previewUrl) serverPreviewUrl = j.previewUrl;
            }
          } catch {
            // Ignore non-JSON error body
          }

          const previewToUse = serverPreviewUrl || drivePreviewCandidate;
          if (
            typeof navigator !== 'undefined' &&
            navigator.onLine &&
            previewToUse &&
            activateDriveOrWebFallback(
              previewToUse,
              'Google Drive ভিউয়ারে প্রদর্শন করা হচ্ছে। সেভ করতে উপরের "সেভ" বাটনে ক্লিক করুন।'
            )
          ) {
            return;
          }

          throw new Error(serverMsg || `PDF লোড ব্যর্থ হয়েছে (${res.status})`);
        }

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) {
          if (
            typeof navigator !== 'undefined' &&
            navigator.onLine &&
            drivePreviewCandidate &&
            activateDriveOrWebFallback(
              drivePreviewCandidate,
              'লিংকটি Google Drive ভিউয়ারে প্রদর্শন করা হচ্ছে।'
            )
          ) {
            return;
          }
          throw new Error('এই লিংকে সরাসরি PDF পাওয়া যায়নি। লিংকটি পাবলিক শেয়ার করা আছে কিনা দেখুন।');
        }

        const fetchedBlob = await readBlobWithProgress(res);
        if (!(await blobStartsWithPdfHeader(fetchedBlob))) {
          if (
            typeof navigator !== 'undefined' &&
            navigator.onLine &&
            drivePreviewCandidate &&
            activateDriveOrWebFallback(
              drivePreviewCandidate,
              'ফাইলটি সরাসরি PDF হিসেবে পাওয়া যায়নি, তাই ড্রাইভ ভিউয়ারে খোলা হয়েছে।'
            )
          ) {
            return;
          }
          throw new Error('ফাইলটি বৈধ PDF ফরম্যাটে নেই।');
        }

        saveOfflineBlobForClass({
          itemId,
          videoName: title,
          pdfUrl,
          pdfBlob: fetchedBlob,
        })
          .then(async (entry) => {
            let localSavedUri: string | undefined;
            if (isCapacitorNative() && !localPdfUri) {
              const dev = await saveToInternalDirectoryIfPermitted(
                pdfSpec.filename,
                undefined,
                fetchedBlob
              ).catch(() => null);
              localSavedUri = dev?.localPdfUri;
            }
            onOfflineCached?.({
              itemId,
              fileSizeBytes: entry.fileSizeBytes,
              hasLocalVideo: Boolean(entry.videoBlob),
              hasLocalPdf: Boolean(entry.pdfBlob || localSavedUri),
              localPdfUri: localSavedUri,
              matchedFileName: localSavedUri ? pdfSpec.filename : undefined,
            });
          })
          .catch(() => {});

        if (!cancelled) {
          setPdfBlob(fetchedBlob);
          setLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        if ((err as { name?: string })?.name === 'AbortError') return;

        // Final automatic fallback to Drive preview if online
        if (
          typeof navigator !== 'undefined' &&
          navigator.onLine &&
          drivePreviewCandidate &&
          activateDriveOrWebFallback(
            drivePreviewCandidate,
            'ফাইলটি ড্রাইভ ভিউয়ারে খোলা হয়েছে। ডাউনলোড করতে "সেভ" বাটনে ক্লিক করুন।'
          )
        ) {
          return;
        }

        setErrorMsg(
          err instanceof Error && err.message
            ? err.message
            : 'PDF ফাইলটি লোড করা যায়নি। ইন্টারনেট সংযোগ বা লিংক পরীক্ষা করুন।'
        );
        setLoading(false);
      }
    }

    loadPdfData();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, itemId, pdfUrl, localPdfUri, reloadKey]);

  // Parse PDFDocumentProxy from Blob with fallback to Drive Preview if PDF.js fails on device
  useEffect(() => {
    if (!isOpen || !pdfBlob || viewerMode !== 'pdfjs') return;
    let cancelled = false;
    let activeLoadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    let openedDoc: PDFDocumentProxy | null = null;

    async function openDocument() {
      setParsingDoc(true);
      setErrorMsg(null);
      setPdfDoc(null);
      setPageCount(0);

      const createDoc = async () => {
        const buf = await pdfBlob!.arrayBuffer();
        const task = pdfjsLib.getDocument({
          data: new Uint8Array(buf),
          standardFontDataUrl: '/pdfjs/standard_fonts/',
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
          wasmUrl: '/pdfjs/wasm/',
        });
        activeLoadingTask = task;
        return task.promise;
      };

      try {
        let doc: PDFDocumentProxy;
        try {
          doc = await createDoc();
        } catch (firstErr) {
          if (cancelled) return;
          await ensureFakeWorkerLoadedIfNeeded();
          if (cancelled) return;
          if (activeLoadingTask) {
            activeLoadingTask.destroy().catch(() => {});
          }
          try {
            doc = await createDoc();
          } catch {
            throw firstErr;
          }
        }

        if (cancelled) {
          activeLoadingTask?.destroy().catch(() => {});
          return;
        }
        openedDoc = doc;

        try {
          const firstPage = await doc.getPage(1);
          if (!cancelled) {
            const vp = firstPage.getViewport({ scale: 1 });
            if (vp.width > 0 && vp.height > 0) {
              const aspect = Math.min(2.4, Math.max(0.45, vp.height / vp.width));
              setDefaultAspect(aspect);
            }
          }
        } catch {
          // Keep default aspect ratio
        }

        if (!cancelled) {
          setPageCount(doc.numPages);
          setPdfDoc(doc);
          setParsingDoc(false);
        }
      } catch {
        if (!cancelled) {
          setParsingDoc(false);
          const normalized = normalizeMediaUrl(pdfUrl);
          const drivePreview = extractGoogleDocsPreviewUrl(normalized);
          if (typeof navigator !== 'undefined' && navigator.onLine && drivePreview) {
            setIframeUrl(drivePreview);
            setViewerMode('iframe');
            setFallbackNotice('ডিভাইসে সরাসরি রেন্ডার না হওয়ায় ড্রাইভ ভিউয়ারে প্রদর্শন করা হচ্ছে।');
            return;
          }
          setErrorMsg(
            'PDF পৃষ্ঠাগুলো প্রদর্শন করা যায়নি। নিচে "মোবাইল ভিউয়ার" বা "PDF সেভ" ব্যবহার করে দেখতে পারেন।'
          );
        }
      }
    }

    openDocument();

    return () => {
      cancelled = true;
      setPdfDoc(null);
      if (activeLoadingTask) {
        activeLoadingTask.destroy().catch(() => {});
        activeLoadingTask = null;
      }
      if (openedDoc) {
        openedDoc.cleanup().catch(() => {});
        openedDoc = null;
      }
    };
  }, [isOpen, pdfBlob, pdfUrl, viewerMode]);

  if (!isOpen) return null;

  const normalizedPdfUrl = normalizeMediaUrl(pdfUrl);
  const pdfSpec = getDirectDownloadSpec(pdfUrl, title, 'pdf');
  const safePdfUrl = pdfSpec.primaryUrl || getSafeDownloadUrl(pdfUrl);
  const fallbackPdfUrl = pdfSpec.fallbackUrl;
  const downloadFilename = pdfSpec.filename;
  const drivePreviewCandidate = getPdfViewerUrl(normalizedPdfUrl) || extractGoogleDocsPreviewUrl(normalizedPdfUrl);
  const gviewFallbackUrl =
    safePdfUrl
      ? `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(safePdfUrl)}`
      : null;

  const directExternalHref =
    typeof navigator !== 'undefined' && !navigator.onLine && blobUrl
      ? blobUrl
      : safePdfUrl || (pdfBlob && blobUrl ? blobUrl : '');

  const canSaveOrDownloadPdf = Boolean((pdfBlob && blobUrl) || safePdfUrl);

  const handleCopyLink = async () => {
    if (!normalizedPdfUrl) return;
    try {
      await navigator.clipboard.writeText(normalizedPdfUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = normalizedPdfUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // Ignore clipboard unavailability
      }
    }
  };

  const handleOpenExternalDownload = async (urlToOpen: string, fallbackUrl?: string | null) => {
    const res = await openExternalDownloadUrl(urlToOpen, fallbackUrl, downloadFilename);
    if (res.opened) {
      setSaveNotice(`ডাউনলোড শুরু হয়েছে: ${downloadFilename}`);
    } else {
      setSaveNotice('ব্রাউজারে PDF ডাউনলোড ওপেন করা যায়নি। "মোবাইল ভিউয়ার" থেকে চেষ্টা করুন।');
    }
  };

  const handleSavePdfClick = async () => {
    if (savingPdf) return;
    setSavingPdf(true);
    setSaveNotice(null);
    try {
      // 1. If offline/loaded PDF bytes exist locally, save directly into Download/NoorElahi/filename.pdf
      if (pdfBlob) {
        if (isCapacitorNative()) {
          const entry = await saveOfflineBlobForClass({
            itemId,
            videoName: title,
            pdfUrl,
            pdfBlob,
          });
          const deviceSave = await saveToInternalDirectoryIfPermitted(
            downloadFilename,
            undefined,
            pdfBlob
          );
          onOfflineCached?.({
            itemId,
            fileSizeBytes: entry.fileSizeBytes,
            hasLocalVideo: Boolean(entry.videoBlob && entry.videoBlob.size > 0),
            hasLocalPdf: true,
            localPdfUri: deviceSave.localPdfUri,
            matchedFileName: downloadFilename,
          });
          setSaveNotice(
            deviceSave.folder
              ? `PDF সফলভাবে ফোনের ${deviceSave.folder} ফোল্ডারে সেভ হয়েছে!`
              : 'PDF সফলভাবে অফলাইনে সেভ হয়েছে!'
          );
          return;
        }
        triggerBrowserSave(pdfBlob, downloadFilename);
        setSaveNotice(`PDF ডাউনলোড শুরু হয়েছে: ${downloadFilename}`);
        return;
      }

      // 2. Capacitor APK Google Drive direct download (no backend proxy):
      // Extract FILE_ID and open direct usercontent download link (with uc?export=download fallback)
      if (pdfSpec.isGoogleDrive && safePdfUrl) {
        await handleOpenExternalDownload(safePdfUrl, fallbackPdfUrl);
        return;
      }

      // 3. Capacitor APK non-Drive direct PDF download via native DownloadManager / Java HttpURLConnection
      if (
        isCapacitorNative() &&
        isNoorNativeStorageAvailable() &&
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        safePdfUrl
      ) {
        const nativeDl = await downloadRemoteFileToCapacitorPublicStorage(
          safePdfUrl,
          downloadFilename,
          'application/pdf'
        );
        if (nativeDl.saved && nativeDl.uri) {
          const downloadedBlob = await readNativePdfAsBlob(nativeDl.uri);
          if (downloadedBlob) {
            await saveOfflineBlobForClass({
              itemId,
              videoName: title,
              pdfUrl,
              pdfBlob: downloadedBlob,
            }).catch(() => {});
          }
          onOfflineCached?.({
            itemId,
            fileSizeBytes: Number(nativeDl.sizeBytes || downloadedBlob?.size || 0),
            hasLocalVideo: false,
            hasLocalPdf: true,
            localPdfUri: nativeDl.uri,
            matchedFileName: downloadFilename,
          });
          setSaveNotice(
            `PDF সফলভাবে ফোনের ${nativeDl.folder || 'Download/NoorElahi'} ফোল্ডারে সেভ হয়েছে!`
          );
          return;
        }
      }

      // 4. Web fallback fetch or external system browser handoff
      if (!isCapacitorNative() && typeof navigator !== 'undefined' && navigator.onLine && pdfUrl) {
        const proxyTarget =
          resolveDownloadProxyUrl(pdfUrl, downloadFilename, 'pdf') ||
          resolveStreamUrl(normalizedPdfUrl, 'pdf');
        if (proxyTarget) {
          const r = await fetch(proxyTarget);
          if (r.ok) {
            const b = await r.blob();
            if (b && (await blobStartsWithPdfHeader(b))) {
              await saveOfflineBlobForClass({
                itemId,
                videoName: title,
                pdfUrl,
                pdfBlob: b,
              });
              triggerBrowserSave(b, downloadFilename);
              setSaveNotice(`PDF ডাউনলোড শুরু হয়েছে: ${downloadFilename}`);
              return;
            }
          }
        }
      }

      if (safePdfUrl) {
        await handleOpenExternalDownload(safePdfUrl, fallbackPdfUrl);
      }
    } catch {
      if (safePdfUrl) {
        await handleOpenExternalDownload(safePdfUrl, fallbackPdfUrl);
      } else {
        setSaveNotice('PDF সেভ করতে সমস্যা হয়েছে। মোবাইল ভিউয়ার থেকে ডাউনলোড করুন।');
      }
    } finally {
      setSavingPdf(false);
    }
  };

  const progressPct =
    loadProgress && loadProgress.total > 0
      ? Math.min(100, Math.round((loadProgress.loaded / loadProgress.total) * 100))
      : null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#020617]/95 backdrop-blur-md overscroll-none">
      <div className="flex items-center justify-between gap-2 px-3 sm:px-4 py-3 border-b border-slate-800 bg-slate-950/95 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-white truncate">{title} — PDF</h3>
            {viewerMode === 'iframe' && (
              <p className="text-[11px] text-cyan-400 truncate">ড্রাইভ / অনলাইন ভিউয়ার</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {viewerMode === 'pdfjs' && pdfDoc && (
            <div className="flex items-center gap-0.5 rounded-xl bg-slate-900 border border-slate-800 px-1 py-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.2).toFixed(2))))}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
                aria-label="জুম কমান"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono-num text-slate-300 px-1">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3.5, Number((z + 0.2).toFixed(2))))}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
                aria-label="জুম বাড়ান"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {viewerMode === 'iframe' && (
            <button
              type="button"
              onClick={() => {
                setViewerMode('pdfjs');
                setReloadKey((k) => k + 1);
              }}
              className="flex items-center gap-1 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2.5 py-2 text-xs font-medium text-slate-200 transition"
              title="সরাসরি রিলোড"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">রিলোড</span>
            </button>
          )}

          {canSaveOrDownloadPdf && (
            <button
              type="button"
              disabled={savingPdf}
              onClick={() => void handleSavePdfClick()}
              className="flex items-center gap-1 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 px-2.5 py-2 text-xs font-semibold text-emerald-300 transition disabled:opacity-60"
              title="মোবাইলে PDF সেভ করুন"
            >
              {savingPdf ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Download className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{savingPdf ? 'সেভ হচ্ছে' : 'ডাউনলোড'}</span>
            </button>
          )}

          {directExternalHref && (
            <button
              type="button"
              onClick={() => void handleOpenExternalDownload(directExternalHref, fallbackPdfUrl)}
              className="flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-200 transition"
              title="ব্রাউজার / মোবাইল ভিউয়ারে খুলুন"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">মোবাইল ভিউয়ার</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-200 transition"
            aria-label="বন্ধ করুন"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {saveNotice && (
        <div className="px-3 sm:px-4 py-2 bg-emerald-500/15 border-b border-emerald-500/30 text-xs text-emerald-300 flex flex-wrap items-center justify-center gap-2 shrink-0">
          <span>{saveNotice}</span>
          {fallbackPdfUrl && (
            <button
              type="button"
              onClick={() => void openExternalDownloadUrl(fallbackPdfUrl, safePdfUrl, downloadFilename)}
              className="underline font-bold text-cyan-300"
            >
              বিকল্প লিংক
            </button>
          )}
        </div>
      )}

      {viewerMode === 'iframe' && fallbackNotice && (
        <div className="px-3 sm:px-4 py-2 bg-cyan-500/10 border-b border-cyan-500/25 flex items-center justify-between gap-2 text-[11px] text-cyan-200 shrink-0">
          <span className="truncate">{fallbackNotice}</span>
          {directExternalHref && (
            <button
              type="button"
              onClick={() => void handleOpenExternalDownload(directExternalHref, fallbackPdfUrl)}
              className="shrink-0 font-bold text-cyan-300 underline"
            >
              ডাউনলোড করুন
            </button>
          )}
        </div>
      )}

      <div
        ref={scrollWrapRef}
        className="flex-1 min-h-0 relative overflow-y-auto overflow-x-auto overscroll-contain pwa-scroll-container bg-slate-900"
      >
        {loading ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
            <Loader2 className="w-9 h-9 text-emerald-400 animate-spin" />
            <p className="text-xs font-medium text-slate-200">
              {progressPct !== null
                ? `PDF লোড হচ্ছে... ${progressPct}%`
                : 'PDF লোড হচ্ছে...'}
            </p>
            {loadProgress && loadProgress.loaded > 0 && (
              <div className="w-full max-w-xs space-y-1.5">
                {progressPct !== null && (
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                )}
                <p className="text-[11px] font-mono-num text-slate-400">
                  {formatMB(loadProgress.loaded)}
                  {loadProgress.total > 0 ? ` / ${formatMB(loadProgress.total)}` : ''}
                </p>
              </div>
            )}
          </div>
        ) : viewerMode === 'iframe' && iframeUrl ? (
          <iframe
            src={iframeUrl}
            title={`${title} — PDF Viewer`}
            className="w-full h-full border-0 bg-white block"
            allow="autoplay; fullscreen"
          />
        ) : errorMsg ? (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-4">
            <p className="text-sm text-rose-200 max-w-sm leading-relaxed">{errorMsg}</p>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="px-4 py-2.5 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>আবার চেষ্টা করুন</span>
              </button>
              {(drivePreviewCandidate || gviewFallbackUrl) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = drivePreviewCandidate || gviewFallbackUrl;
                    if (!target) return;
                    setIframeUrl(target);
                    setViewerMode('iframe');
                    setErrorMsg(null);
                    setFallbackNotice('অনলাইন ভিউয়ারে প্রদর্শন করা হচ্ছে।');
                  }}
                  className="px-4 py-2.5 rounded-xl bg-cyan-500 text-slate-950 text-xs font-bold flex items-center gap-1.5"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>অনলাইন ভিউয়ার</span>
                </button>
              )}
              {safePdfUrl && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleOpenExternalDownload(directExternalHref || safePdfUrl, fallbackPdfUrl)}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>ডাউনলোড করুন</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="text-emerald-300">কপি হয়েছে</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>লিংক কপি</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        ) : parsingDoc || !pdfDoc ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 p-6">
            <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
            <p className="text-xs text-slate-300">PDF প্রস্তুত হচ্ছে...</p>
          </div>
        ) : (
          <PdfReaderViewport
            pdfDoc={pdfDoc}
            pageCount={pageCount}
            containerWidth={containerWidth}
            zoom={zoom}
            onZoomChange={setZoom}
            defaultAspect={defaultAspect}
            reloadKey={reloadKey}
            scrollWrapRef={scrollWrapRef}
          />
        )}
      </div>
    </div>
  );
};
