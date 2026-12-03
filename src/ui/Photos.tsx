import { useEffect, useRef } from 'react';
import type { TaskPhoto } from '../lib/photos';

/** A phone photo made small enough to upload quickly: the long side at most `max` pixels, as JPEG. */
export async function shrinkPhoto(file: Blob, max = 1600, quality = 0.8): Promise<Blob> {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('לא הצלחתי לקרוא את התמונה'))), 'image/jpeg', quality),
    );
  } finally {
    URL.revokeObjectURL(src);
  }
}

function CameraIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14.5 4h-5L7.5 6.5H5a2 2 0 0 0-2 2V17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5a2 2 0 0 0-2-2h-2.5z" />
      <circle cx="12" cy="12.5" r="3.5" />
    </svg>
  );
}

/** The photos of one task, and a button to add one (the phone offers the camera or the gallery). */
export function TaskPhotos({
  photos,
  canAdd,
  busy,
  failed,
  onAdd,
  onOpen,
}: {
  photos: TaskPhoto[];
  canAdd: boolean;
  busy: boolean;
  failed: boolean;
  onAdd: (file: File) => void;
  onOpen: (photo: TaskPhoto) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  if (!photos.length && !canAdd) return null;

  return (
    <div className="photos">
      {photos.map((p) => (
        <button key={p.id} className="photo-thumb" onClick={() => onOpen(p)} aria-label="פתיחת התמונה">
          <img src={p.url} alt="" loading="lazy" />
        </button>
      ))}
      {canAdd && (
        <>
          <button
            className={photos.length ? 'photo-add photo-add-tile' : 'photo-add'}
            disabled={busy}
            onClick={() => input.current?.click()}
            aria-label="הוספת תמונה"
          >
            {busy ? <span className="spinner" aria-hidden /> : <CameraIcon />}
            {busy ? photos.length ? null : 'מעלה…' : photos.length ? <span className="photo-add-plus">עוד</span> : 'הוספת תמונה'}
          </button>
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onAdd(file);
            }}
          />
        </>
      )}
      {failed && <span className="photo-failed">התמונה לא עלתה. בודקים שיש קליטה ומנסים שוב.</span>}
    </div>
  );
}

/** One photo over the whole screen; a tap outside it or ✕ closes it. */
export function PhotoViewer({
  photo,
  title,
  onClose,
  onDelete,
}: {
  photo: TaskPhoto;
  title: string;
  onClose: () => void;
  /** Only for whoever may delete it. */
  onDelete?: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const when = new Date(photo.created_at).toLocaleString('he-IL', {
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="viewer-bar" onClick={(e) => e.stopPropagation()}>
        <button className="viewer-btn" onClick={onClose} aria-label="סגירה">
          ✕
        </button>
        <div className="viewer-title">
          <div>{title}</div>
          <div className="viewer-when">הועלתה {when}</div>
        </div>
        {onDelete ? (
          <button
            className="viewer-btn viewer-delete"
            onClick={() => {
              if (window.confirm('למחוק את התמונה?')) onDelete();
            }}
          >
            מחיקה
          </button>
        ) : (
          <span />
        )}
      </div>
      <img className="viewer-img" src={photo.url} alt={title} onClick={(e) => e.stopPropagation()} />
    </div>
  );
}
