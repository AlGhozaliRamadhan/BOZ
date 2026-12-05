'use client';

// ─── chat/_hooks/useComposerAttachments.ts ──────────────────────────────────
// Owns the composer's attachment rail: picking/pasting/dropping files, the
// immediate upload to the local store, retry/remove, and the ready references
// a send hands to the stream manager.
//
// Uploading at pick time (rather than at send) keeps the send path fast and
// lets a failed file block the turn until it is retried or removed, matching
// the harness composer. Server copies are deleted only when the user removes a
// file that was never sent.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  attachmentKindFor,
  chatAttachmentUrl,
  formatAttachmentBytes,
  inferAttachmentMediaType,
  isSupportedImageMediaType,
  MAX_ATTACHMENT_BYTES,
  MAX_CHAT_ATTACHMENTS,
  normalizeAttachmentMediaType,
  parseChatAttachmentRef,
  sanitizeAttachmentName,
  type ChatAttachmentRef,
} from '@/shared/chat-attachments';

export type ComposerAttachmentStatus = 'uploading' | 'ready' | 'error';

/** One row in the composer rail. `key` is stable across the upload. */
export interface ComposerAttachment extends ChatAttachmentRef {
  key: string;
  status: ComposerAttachmentStatus;
  previewUrl?: string;
  error?: string;
}

function localKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function defaultAttachmentName(mediaType: string): string {
  const extension = mediaType.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
  return isSupportedImageMediaType(mediaType) ? `pasted-image.${extension}` : `attachment.${extension}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : 'Upload failed';
}

export function useComposerAttachments() {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  // Synchronous count so two adds in one tick cannot both claim the last slot.
  const countRef = useRef(0);
  const mountedRef = useRef(true);
  const teardownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filesRef = useRef(new Map<string, File>());
  const uploadsRef = useRef(new Map<string, AbortController>());
  const previewUrlsRef = useRef(new Set<string>());

  useEffect(() => {
    mountedRef.current = true;
    if (teardownTimerRef.current) {
      clearTimeout(teardownTimerRef.current);
      teardownTimerRef.current = null;
    }
    return () => {
      mountedRef.current = false;
      // Deferred so React Strict Mode's mount → unmount → mount cycle does not
      // abort a live upload or revoke thumbnails the remounted view still uses.
      teardownTimerRef.current = setTimeout(() => {
        teardownTimerRef.current = null;
        if (mountedRef.current) return;
        uploadsRef.current.forEach((controller) => controller.abort());
        uploadsRef.current.clear();
        previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
        previewUrlsRef.current.clear();
      }, 0);
    };
  }, []);

  const upload = useCallback(async (key: string, file: File): Promise<void> => {
    uploadsRef.current.get(key)?.abort();
    const controller = new AbortController();
    uploadsRef.current.set(key, controller);
    setAttachments((prev) => prev.map((item) =>
      item.key === key ? { ...item, status: 'uploading', error: undefined } : item));

    try {
      const body = new FormData();
      body.append('file', file, file.name || 'attachment');
      const response = await fetch('/api/chat/attachments', {
        method: 'POST',
        body,
        signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload && typeof payload === 'object'
          && typeof (payload as { error?: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `Upload failed (${response.status})`;
        throw new Error(message);
      }
      const ref = parseChatAttachmentRef(payload);
      if (controller.signal.aborted || !mountedRef.current) return;

      const previousPreview = attachmentsRef.current.find((item) => item.key === key)?.previewUrl;
      if (previousPreview?.startsWith('blob:')) {
        URL.revokeObjectURL(previousPreview);
        previewUrlsRef.current.delete(previousPreview);
      }
      setAttachments((prev) => prev.map((item) => item.key === key
        ? {
            ...item,
            ...ref,
            key,
            status: 'ready',
            error: undefined,
            previewUrl: ref.kind === 'image' ? chatAttachmentUrl(ref.id) : undefined,
          }
        : item));
    } catch (error) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setAttachments((prev) => prev.map((item) => item.key === key
        ? { ...item, status: 'error', error: errorMessage(error) }
        : item));
    } finally {
      if (uploadsRef.current.get(key) === controller) uploadsRef.current.delete(key);
    }
  }, []);

  const addFiles = useCallback((input: FileList | readonly File[] | null | undefined): void => {
    const files = input ? Array.from(input) : [];
    if (files.length === 0) return;

    let slots = MAX_CHAT_ATTACHMENTS - countRef.current;
    if (slots <= 0) {
      setNotice(`You can attach up to ${MAX_CHAT_ATTACHMENTS} files per message.`);
      return;
    }

    const accepted: ComposerAttachment[] = [];
    const problems: string[] = [];
    for (const file of files) {
      if (slots <= 0) {
        problems.push(`Only the first ${MAX_CHAT_ATTACHMENTS} attachments were added.`);
        break;
      }
      if (file.size <= 0) {
        problems.push(`${file.name || 'That file'} is empty.`);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        problems.push(`${file.name || 'That file'} is larger than ${formatAttachmentBytes(MAX_ATTACHMENT_BYTES)}.`);
        continue;
      }
      const declaredType = normalizeAttachmentMediaType(file.type);
      const mediaType = declaredType === 'application/octet-stream'
        ? inferAttachmentMediaType(file.name)
        : declaredType;
      const name = sanitizeAttachmentName(file.name || defaultAttachmentName(mediaType));
      const key = localKey();
      const previewUrl = isSupportedImageMediaType(mediaType) ? URL.createObjectURL(file) : undefined;
      if (previewUrl) previewUrlsRef.current.add(previewUrl);
      filesRef.current.set(key, file);
      accepted.push({
        key,
        id: key,
        name,
        bytes: file.size,
        mediaType,
        kind: attachmentKindFor(mediaType),
        status: 'uploading',
        ...(previewUrl ? { previewUrl } : {}),
      });
      slots -= 1;
    }

    if (accepted.length === 0) {
      if (problems.length > 0) setNotice(problems[0]);
      return;
    }

    countRef.current += accepted.length;
    setAttachments((prev) => [...prev, ...accepted]);
    setNotice(problems.length > 0 ? problems[0] : null);
    for (const item of accepted) {
      const file = filesRef.current.get(item.key);
      if (file) void upload(item.key, file);
    }
  }, [upload]);

  const remove = useCallback((key: string): void => {
    const current = attachmentsRef.current.find((item) => item.key === key);
    uploadsRef.current.get(key)?.abort();
    uploadsRef.current.delete(key);
    filesRef.current.delete(key);

    if (current?.previewUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(current.previewUrl);
      previewUrlsRef.current.delete(current.previewUrl);
    }
    if (current?.status === 'ready') {
      void fetch(chatAttachmentUrl(current.id), { method: 'DELETE' }).catch(() => {
        // The stored copy is a cache; a failed cleanup must not break the UI.
      });
    }

    countRef.current = Math.max(0, countRef.current - 1);
    setAttachments((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const retry = useCallback((key: string): void => {
    const file = filesRef.current.get(key);
    if (file) void upload(key, file);
  }, [upload]);

  /**
   * Resets the rail. Stored copies are kept by default because a successful
   * send just handed their refs to the persisted user message; pass
   * `deleteStored: true` when discarding files the user never sent.
   */
  const clear = useCallback((options?: { deleteStored?: boolean }): void => {
    if (options?.deleteStored) {
      for (const item of attachmentsRef.current) {
        if (item.status === 'ready') {
          void fetch(chatAttachmentUrl(item.id), { method: 'DELETE' }).catch(() => {
            // Cleanup is best-effort; an orphaned file is harmless.
          });
        }
      }
    }
    uploadsRef.current.forEach((controller) => controller.abort());
    uploadsRef.current.clear();
    filesRef.current.clear();
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current.clear();
    countRef.current = 0;
    setAttachments([]);
    setNotice(null);
  }, []);

  const dismissNotice = useCallback((): void => setNotice(null), []);

  const readyAttachments = useMemo<ChatAttachmentRef[]>(() => (
    attachments
      .filter((item) => item.status === 'ready')
      .map(({ key: _key, status: _status, previewUrl: _previewUrl, error: _error, ...ref }) => ref)
  ), [attachments]);

  const uploading = attachments.some((item) => item.status === 'uploading');
  const failed = attachments.some((item) => item.status === 'error');

  return {
    attachments,
    readyAttachments,
    uploading,
    failed,
    notice,
    dismissNotice,
    addFiles,
    remove,
    retry,
    clear,
  };
}
