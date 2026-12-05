'use client';

// ─── chat/_components/AttachmentLightbox.tsx ────────────────────────────────
// Full-screen preview for an attached image, shared by the composer rail and
// the transcript. Dismisses on backdrop click or Escape and leaves the page
// scroll locked only while it is open.

import { useEffect, useRef } from 'react';
import styles from './AttachmentLightbox.module.css';

interface AttachmentLightboxProps {
  src: string;
  alt: string;
  /** Optional download href; defaults to the preview src. */
  downloadHref?: string;
  onClose: () => void;
}

export default function AttachmentLightbox({ src, alt, downloadHref, onClose }: AttachmentLightboxProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div
      className={styles['attachment-lightbox']}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${alt}`}
      onClick={onClose}
    >
      <div className={styles['attachment-lightbox-toolbar']} onClick={(event) => event.stopPropagation()}>
        <span className={styles['attachment-lightbox-name']} title={alt}>{alt}</span>
        <a
          className={styles['attachment-lightbox-action']}
          href={downloadHref ?? src}
          download={alt}
          title="Download"
          aria-label={`Download ${alt}`}
        >
          <i className="fa-solid fa-download" aria-hidden="true"></i>
        </a>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles['attachment-lightbox-action']}
          onClick={onClose}
          title="Close preview (Esc)"
          aria-label="Close preview"
        >
          <i className="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>
      <img
        className={styles['attachment-lightbox-image']}
        src={src}
        alt={alt}
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  );
}
