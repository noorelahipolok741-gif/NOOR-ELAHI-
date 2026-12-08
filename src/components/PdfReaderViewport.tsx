import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Loader2, RotateCcw } from 'lucide-react';

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  zoom: number;
  defaultAspect: number;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  eager: boolean;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  containerWidth,
  zoom,
  defaultAspect,
  scrollRootRef,
  eager,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeTaskRef = useRef<RenderTask | null>(null);
  const renderSerialRef = useRef(0);

  const [inView, setInView] = useState(eager);
  const [rendered, setRendered] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [dims, setDims] = useState<{ width: number; height: number }>(() => {
    const w = Math.floor(containerWidth * zoom);
    return { width: w, height: Math.floor(w * defaultAspect) };
  });

  useEffect(() => {
    setDims((prev) => {
      const w = Math.floor(containerWidth * zoom);
      const ratio = prev.width > 0 ? prev.height / prev.width : defaultAspect;
      return { width: w, height: Math.max(120, Math.floor(w * ratio)) };
    });
  }, [containerWidth, zoom, defaultAspect]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
          } else if (!eager) {
            const rect = entry.boundingClientRect;
            if (Math.abs(rect.top) > 3600) {
              setInView(false);
              setRendered(false);
            }
          }
        }
      },
      {
        root: scrollRootRef.current || null,
        rootMargin: '1100px 0px',
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRootRef, eager]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    const mySerial = ++renderSerialRef.current;

    const timer = window.setTimeout(async () => {
      const prevTask = activeTaskRef.current;
      if (prevTask) {
        try {
          prevTask.cancel();
          await prevTask.promise.catch(() => {});
        } catch {
          // Ignore cancellation error
        }
        if (activeTaskRef.current === prevTask) {
          activeTaskRef.current = null;
        }
      }

      if (cancelled || mySerial !== renderSerialRef.current) return;

      try {
        setPageError(false);
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled || mySerial !== renderSerialRef.current) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const cssScale = (containerWidth / baseViewport.width) * zoom;
        const displayViewport = page.getViewport({ scale: cssScale });
        const dispW = Math.max(200, Math.floor(displayViewport.width));
        const dispH = Math.max(200, Math.floor(displayViewport.height));

        setDims({ width: dispW, height: dispH });

        const rawDpr = Math.min(window.devicePixelRatio || 1, 2.25);
        const maxPixels = 3_800_000;
        const rawPixels = dispW * dispH * rawDpr * rawDpr;
        const safeDpr =
          rawPixels > maxPixels
            ? Math.max(1, Math.sqrt(maxPixels / (dispW * dispH)))
            : rawDpr;

        const renderViewport = page.getViewport({ scale: cssScale * safeDpr });
        const canvas = canvasRef.current;
        if (!canvas || cancelled || mySerial !== renderSerialRef.current) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${dispW}px`;
        canvas.style.height = `${dispH}px`;

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          throw new Error('2D canvas unavailable');
        }

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport: renderViewport,
          background: '#ffffff',
        });
        activeTaskRef.current = task;

        await task.promise;
        if (activeTaskRef.current === task) {
          activeTaskRef.current = null;
        }
        if (!cancelled && mySerial === renderSerialRef.current) {
          setRendered(true);
        }
      } catch (err) {
        if (cancelled || mySerial !== renderSerialRef.current) return;
        const name = (err as { name?: string })?.name || '';
        const msg = err instanceof Error ? err.message : '';
        if (name === 'RenderingCancelledException' || msg.includes('Rendering cancelled')) {
          return;
        }
        setPageError(true);
      }
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      const t = activeTaskRef.current;
      if (t) {
        try {
          t.cancel();
        } catch {
          // Ignore cancel error
        }
      }
    };
  }, [inView, pdfDoc, pageNumber, containerWidth, zoom, retryTick]);

  return (
    <div
      ref={containerRef}
      className="relative rounded-xl overflow-hidden bg-white shadow-xl border border-slate-700/50 mx-auto shrink-0"
      style={{ width: `${dims.width}px`, height: `${dims.height}px` }}
    >
      {inView && (
        <canvas
          ref={canvasRef}
          className="block"
          style={{ width: `${dims.width}px`, height: `${dims.height}px` }}
        />
      )}

      {(!inView || !rendered) && !pageError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-100/95 text-slate-600 pointer-events-none">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
          <span className="text-[11px] font-medium">লোড হচ্ছে...</span>
        </div>
      )}

      {pageError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-slate-900/95 text-slate-200 p-4 text-center">
          <p className="text-xs text-rose-300">পৃষ্ঠা প্রদর্শন করা যায়নি</p>
          <button
            type="button"
            onClick={() => setRetryTick((k) => k + 1)}
            className="px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 text-xs font-bold flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>পুনরায় লোড</span>
          </button>
        </div>
      )}
    </div>
  );
};

interface PdfReaderViewportProps {
  pdfDoc: PDFDocumentProxy;
  pageCount: number;
  containerWidth: number;
  zoom: number;
  onZoomChange: (nextZoom: number) => void;
  defaultAspect: number;
  reloadKey: number;
  scrollWrapRef: React.RefObject<HTMLDivElement | null>;
}

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 3.5;

function clampZoom(val: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(val.toFixed(2))));
}

function getTouchDistance(t1: React.Touch, t2: React.Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

export const PdfReaderViewport: React.FC<PdfReaderViewportProps> = ({
  pdfDoc,
  pageCount,
  containerWidth,
  zoom,
  onZoomChange,
  defaultAspect,
  reloadKey,
  scrollWrapRef,
}) => {
  const pagesStageRef = useRef<HTMLDivElement | null>(null);
  const [isPinching, setIsPinching] = useState(false);

  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startZoom: number;
    liveScale: number;
    originX: number;
    originY: number;
    clientMidX: number;
    clientMidY: number;
    rafId: number | null;
  }>({
    active: false,
    startDist: 0,
    startZoom: 1,
    liveScale: 1,
    originX: 0,
    originY: 0,
    clientMidX: 0,
    clientMidY: 0,
    rafId: null,
  });

  const dragPanRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  const clearStageTransform = () => {
    const stage = pagesStageRef.current;
    if (!stage) return;
    stage.style.transform = '';
    stage.style.transformOrigin = '';
    stage.style.willChange = 'auto';
  };

  useEffect(() => {
    return () => {
      if (pinchRef.current.rafId !== null) {
        cancelAnimationFrame(pinchRef.current.rafId);
      }
    };
  }, []);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      const scroller = scrollWrapRef.current;
      const stage = pagesStageRef.current;
      if (!scroller || !stage) return;

      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.max(12, getTouchDistance(t1, t2));
      const midX = (t1.clientX + t2.clientX) / 2;
      const midY = (t1.clientY + t2.clientY) / 2;
      const stageRect = stage.getBoundingClientRect();

      pinchRef.current = {
        active: true,
        startDist: dist,
        startZoom: zoom,
        liveScale: 1,
        originX: midX - stageRect.left,
        originY: midY - stageRect.top,
        clientMidX: midX,
        clientMidY: midY,
        rafId: pinchRef.current.rafId,
      };
      stage.style.willChange = 'transform';
      stage.style.transformOrigin = `${pinchRef.current.originX}px ${pinchRef.current.originY}px`;
      setIsPinching(true);
    } else if (e.touches.length === 1 && !pinchRef.current.active) {
      // Track double-tap for Google Drive style quick zoom
      const touch = e.touches[0];
      const now = Date.now();
      const prev = lastTapRef.current;
      if (
        prev &&
        now - prev.time < 280 &&
        Math.hypot(touch.clientX - prev.x, touch.clientY - prev.y) < 36
      ) {
        lastTapRef.current = null;
        const scroller = scrollWrapRef.current;
        const targetZoom = zoom > 1.25 ? 1 : 1.85;
        const ratio = targetZoom / zoom;
        if (scroller) {
          const rect = scroller.getBoundingClientRect();
          const relX = touch.clientX - rect.left;
          const relY = touch.clientY - rect.top;
          const nextScrollLeft = Math.max(0, (scroller.scrollLeft + relX) * ratio - relX);
          const nextScrollTop = Math.max(0, (scroller.scrollTop + relY) * ratio - relY);
          onZoomChange(targetZoom);
          requestAnimationFrame(() => {
            scroller.scrollTo({
              left: nextScrollLeft,
              top: nextScrollTop,
              behavior: 'smooth',
            });
          });
        } else {
          onZoomChange(targetZoom);
        }
      } else {
        lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!pinchRef.current.active || e.touches.length < 2) return;
    e.preventDefault();

    const t1 = e.touches[0];
    const t2 = e.touches[1];
    const dist = Math.max(12, getTouchDistance(t1, t2));
    const desiredZoom = clampZoom(pinchRef.current.startZoom * (dist / pinchRef.current.startDist));
    const liveScale = desiredZoom / pinchRef.current.startZoom;
    pinchRef.current.liveScale = liveScale;
    pinchRef.current.clientMidX = (t1.clientX + t2.clientX) / 2;
    pinchRef.current.clientMidY = (t1.clientY + t2.clientY) / 2;

    if (pinchRef.current.rafId === null) {
      pinchRef.current.rafId = requestAnimationFrame(() => {
        pinchRef.current.rafId = null;
        const stage = pagesStageRef.current;
        if (stage && pinchRef.current.active) {
          stage.style.transform = `scale(${pinchRef.current.liveScale})`;
        }
      });
    }
  };

  const finishPinch = () => {
    if (!pinchRef.current.active) return;
    if (pinchRef.current.rafId !== null) {
      cancelAnimationFrame(pinchRef.current.rafId);
      pinchRef.current.rafId = null;
    }

    const scroller = scrollWrapRef.current;
    const prevZoom = pinchRef.current.startZoom;
    const nextZoom = clampZoom(prevZoom * pinchRef.current.liveScale);
    const scaleFactor = nextZoom / prevZoom;
    const midX = pinchRef.current.clientMidX;
    const midY = pinchRef.current.clientMidY;

    pinchRef.current.active = false;
    pinchRef.current.liveScale = 1;
    setIsPinching(false);
    clearStageTransform();

    if (Math.abs(nextZoom - prevZoom) >= 0.02) {
      onZoomChange(nextZoom);
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const viewX = midX - rect.left;
        const viewY = midY - rect.top;
        const targetLeft = Math.max(0, (scroller.scrollLeft + viewX) * scaleFactor - viewX);
        const targetTop = Math.max(0, (scroller.scrollTop + viewY) * scaleFactor - viewY);
        requestAnimationFrame(() => {
          scroller.scrollLeft = targetLeft;
          scroller.scrollTop = targetTop;
        });
      }
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const scroller = scrollWrapRef.current;
    if (!scroller || zoom <= 1.02 || e.button !== 0) return;
    dragPanRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: scroller.scrollLeft,
      scrollTop: scroller.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const scroller = scrollWrapRef.current;
    if (!dragPanRef.current.active || !scroller) return;
    const dx = e.clientX - dragPanRef.current.startX;
    const dy = e.clientY - dragPanRef.current.startY;
    scroller.scrollLeft = dragPanRef.current.scrollLeft - dx;
    scroller.scrollTop = dragPanRef.current.scrollTop - dy;
  };

  const stopMousePan = () => {
    dragPanRef.current.active = false;
  };

  return (
    <div
      ref={pagesStageRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={finishPinch}
      onTouchCancel={finishPinch}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={stopMousePan}
      onMouseLeave={stopMousePan}
      style={{
        touchAction: isPinching ? 'none' : 'pan-x pan-y',
        minWidth: '100%',
      }}
      className={`py-4 px-3 space-y-3.5 inline-flex flex-col items-center select-none ${
        zoom > 1.02 ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
    >
      {Array.from({ length: pageCount }, (_, i) => i + 1).map((pageNum) => (
        <PdfPageCanvas
          key={`${reloadKey}-${pageNum}`}
          pdfDoc={pdfDoc}
          pageNumber={pageNum}
          containerWidth={containerWidth}
          zoom={zoom}
          defaultAspect={defaultAspect}
          scrollRootRef={scrollWrapRef}
          eager={pageNum <= 3}
        />
      ))}
    </div>
  );
};
