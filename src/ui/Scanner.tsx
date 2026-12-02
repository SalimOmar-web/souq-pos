import { useEffect, useRef, useState } from 'react';
import { hasBarcodeDetector, hasLiveCamera } from '../platform';
import { Modal, openDialog } from './kit';
import { Camera } from 'lucide-react';

// product barcodes only — QR is excluded so payment and ID codes are never captured
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'codabar'];

/** facing 'user' = front camera (employee badges at the tablet); badge = also read QR codes */
export function scanBarcode(opts: { facing?: 'user' | 'environment'; badge?: boolean } = {}): Promise<string | null> {
  return openDialog<string | null>((close) => <ScanDlg close={close} facing={opts.facing || 'environment'} formats={opts.badge ? [...FORMATS, 'qr_code'] : FORMATS} />);
}

function ScanDlg({ close, facing, formats }: { close: (v: string | null) => void; facing: 'user' | 'environment'; formats: string[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState('');
  const live = hasLiveCamera() && hasBarcodeDetector();
  useEffect(() => {
    if (!live) return;
    let stream: MediaStream | null = null; let stop = false;
    const det = new (window as any).BarcodeDetector({ formats });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing }, audio: false });
        if (!video.current) return;
        video.current.srcObject = stream; await video.current.play();
        const loop = async () => {
          if (stop || !video.current) return;
          try {
            const r = await det.detect(video.current);
            if (r[0]?.rawValue) { navigator.vibrate?.(60); close(String(r[0].rawValue)); return; }
          } catch { /* keep trying */ }
          setTimeout(loop, 140);
        };
        loop();
      } catch { setMsg('تعذّر فتح الكاميرا — اسمح بالوصول للكاميرا من إعدادات المتصفح'); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [live, close, facing, formats]);

  const fromPhoto = async (f: File | undefined) => {
    if (!f) return;
    if (!hasBarcodeDetector()) { setMsg('قارئ الباركود غير مدعوم في هذا المتصفح — استخدم Chrome على أندرويد أو قارئ بلوتوث'); return; }
    try {
      const bmp = await createImageBitmap(f);
      const r = await new (window as any).BarcodeDetector({ formats }).detect(bmp);
      if (r[0]?.rawValue) close(String(r[0].rawValue)); else setMsg('لم يُعثر على باركود — قرّب الكاميرا وأعد المحاولة');
    } catch { setMsg('تعذّرت قراءة الصورة'); }
  };

  return (
    <Modal title="مسح الباركود" onClose={() => close(null)}>
      {live ? <div className="cam"><video ref={video} playsInline muted /><span className="cam-line" /></div> : (
        <label className="btn primary block photo-scan">
          <Camera className="ic" aria-hidden /> التقط صورة للباركود
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => fromPhoto(e.target.files?.[0])} />
        </label>
      )}
      {msg && <p className="err center">{msg}</p>}
      <p className="hint center">يمكن أيضاً استخدام قارئ باركود بلوتوث أو USB — امسح مباشرة في خانة البحث.</p>
    </Modal>
  );
}
