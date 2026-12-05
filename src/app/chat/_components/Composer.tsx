'use client';

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type DragEvent, type KeyboardEvent, type RefObject, type SetStateAction } from 'react';
import ChatEffortPicker from './ChatEffortPicker';
import ChatModelPicker from './ChatModelPicker';
import ChatRiskPicker from './ChatRiskPicker';
import AttachmentLightbox from './AttachmentLightbox';
import { parseTickerArgPrompt } from '@/shared/boz-skills';
import { formatAttachmentBytes, supportsImageInput } from '@/shared/chat-attachments';
import { SYMBOL_MARKET_LABEL, type SymbolMarket } from '@/shared/symbol-search';
import { useLoadMoreOnScroll, useSymbolSearch } from '@/app/lib/hooks';
import { attachmentIconClass } from '../_lib/attachment-icons';
import type { ComposerAttachment } from '../_hooks/useComposerAttachments';
import styles from './Composer.module.css';

interface SlashMenuItem {
  cmd: string;
  title: string;
  desc: string;
  icon: string;
  needsTicker?: boolean;
}

interface TickerResult {
  symbol: string;
  name: string;
  exchange?: string;
  type?: string;
  market?: string;
}

/** Fallback when the skills API is unreachable. Mirrors the committed BOZ skill frontmatter. */
const FALLBACK_SLASH_COMMANDS: SlashMenuItem[] = [
  { cmd: '/intraday ', title: 'Intraday', desc: 'Live intraday analysis & key levels [ticker]', icon: 'fa-chart-line', needsTicker: true },
  { cmd: '/longterm ', title: 'Longterm', desc: 'Fundamental analysis & long-term outlook [ticker]', icon: 'fa-scale-balanced', needsTicker: true },
  { cmd: '/price ', title: 'Price', desc: 'Quick live price check for any asset [ticker]', icon: 'fa-tag', needsTicker: true },
  { cmd: '/newsintel ', title: '/newsintel', desc: 'Scan latest market headlines', icon: 'fa-newspaper', needsTicker: false },
];

interface ComposerProps {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  loading: boolean;
  stopping?: boolean;
  onSend: () => void;
  onStop: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  attachments: ComposerAttachment[];
  attachmentsUploading: boolean;
  attachmentNotice: string | null;
  onDismissAttachmentNotice: () => void;
  onAddFiles: (files: FileList | readonly File[] | null | undefined) => void;
  onRemoveAttachment: (key: string) => void;
  onRetryAttachment: (key: string) => void;
  activeModel?: string;
  activeProvider?: string;
}

export default function Composer({
  input,
  setInput,
  loading,
  stopping,
  onSend,
  onStop,
  textareaRef,
  attachments,
  attachmentsUploading,
  attachmentNotice,
  onDismissAttachmentNotice,
  onAddFiles,
  onRemoveAttachment,
  onRetryAttachment,
  activeModel,
  activeProvider,
}: ComposerProps) {
  // Dynamic menu loaded from the skills API. Each skill folder adds one slash command.
  const [slashCommands, setSlashCommands] = useState<SlashMenuItem[]>(FALLBACK_SLASH_COMMANDS);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/skills')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.commands) && data.commands.length) {
          setSlashCommands(data.commands);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // ── Attachment picker ───────────────────────────────────────────────────
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachment | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!addMenuOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (addMenuRef.current?.contains(event.target as Node)) return;
      if (addButtonRef.current?.contains(event.target as Node)) return;
      setAddMenuOpen(false);
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setAddMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [addMenuOpen]);

  const openFilePicker = (inputEl: HTMLInputElement | null) => {
    setAddMenuOpen(false);
    if (!inputEl) return;
    // Reset so picking the same file twice still fires a change event.
    inputEl.value = '';
    inputEl.click();
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    onAddFiles(event.target.files);
    event.target.value = '';
  };

  const hasFileDrag = (event: DragEvent) =>
    Array.from(event.dataTransfer.types).includes('Files');

  const handleDragEnter = (event: DragEvent) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent) => {
    if (!hasFileDrag(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    onAddFiles(event.dataTransfer.files);
  };

  const attachmentBlocked = attachments.some((item) => item.status !== 'ready');
  const hasSendableAttachment = attachments.some((item) => item.status === 'ready');
  const canSend = input.trim().length > 0 || hasSendableAttachment;
  const sendBlocked = !loading && (attachmentBlocked || !canSend);
  const imageCount = attachments.filter((item) => item.kind === 'image').length;
  const imagesNotVisible = imageCount > 0
    && !!activeModel
    && !!activeProvider
    && !supportsImageInput(activeProvider, activeModel);

  // ── Ticker picker ────────────────────────────────────────────────────────
  // `/intraday nvx` offers the tickers that match, the same market-aware
  // search the ticker page and Discover use, so the symbol never has to be
  // guessed. Results load a page at a time — nothing is pre-truncated, and
  // indices are no longer filtered out just for starting with `^`.
  const [tickerHighlight, setTickerHighlight] = useState(0);
  // Escape dismisses the picker; typing the next character brings it back.
  const [tickerDismissed, setTickerDismissed] = useState(false);

  const tickerPrompt = useMemo(
    () => parseTickerArgPrompt(input, slashCommands),
    [input, slashCommands],
  );
  const tickerQuery = tickerPrompt?.query ?? '';
  const tickerSearch = useSymbolSearch(tickerQuery, {
    enabled: !!tickerPrompt && !tickerDismissed,
  });
  const tickerResults = tickerSearch.results as TickerResult[];
  const tickerSearching = tickerSearch.isSearching;
  const tickerLoadMoreRef = useLoadMoreOnScroll(
    tickerSearch.hasMore,
    tickerSearch.isSearching || tickerSearch.isLoadingMore,
    tickerSearch.loadMore,
  );

  const pickerOpen =
    !!tickerPrompt &&
    !tickerDismissed &&
    (tickerResults.length > 0 || tickerSearching || tickerQuery.length === 0);

  useEffect(() => {
    if (!tickerPrompt) {
      setTickerHighlight(0);
      return;
    }
    setTickerHighlight(0);
    setTickerDismissed(false);
  }, [tickerPrompt?.cmd, tickerQuery]);

  const selectTicker = (symbol: string) => {
    if (!tickerPrompt) return;
    setInput(tickerPrompt.apply(symbol));
    tickerSearch.reset();
    setTickerDismissed(true);
    // Put the caret after the symbol so the user can keep typing immediately.
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && addMenuOpen) {
      e.preventDefault();
      setAddMenuOpen(false);
      return;
    }
    if (e.key === 'Escape' && pickerOpen) {
      // Close the picker first; only an open composer with no picker means stop.
      e.preventDefault();
      tickerSearch.reset();
      setTickerDismissed(true);
      return;
    }
    if (pickerOpen && tickerResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setTickerHighlight((prev) => Math.min(prev + 1, tickerResults.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setTickerHighlight((prev) => Math.max(prev - 1, 0));
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const picked = tickerResults[tickerHighlight];
        if (picked) selectTicker(picked.symbol);
        return;
      }
    }
    if (e.key === 'Escape' && loading) {
      e.preventDefault();
      onStop();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!loading && !sendBlocked) {
        onSend();
      }
    }
  };

  const commandItem = () => {
    setAddMenuOpen(false);
    setInput((prev) => (prev.trim() ? prev : '/'));
    textareaRef.current?.focus();
  };

  return (
    <>
      <div
        className={`${styles['chat-composer']}${dragActive ? ` ${styles['chat-composer-dragging']}` : ''}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {addMenuOpen && (
          <div
            ref={addMenuRef}
            className={styles['chat-add-menu']}
            role="menu"
            aria-label="Add files or run commands"
          >
            <span className={styles['chat-add-menu-label']}>Add</span>
            <button
              type="button"
              role="menuitem"
              className={styles['chat-add-menu-item']}
              onClick={() => openFilePicker(imageInputRef.current)}
            >
              <i className="fa-regular fa-image" aria-hidden="true"></i>
              <span className={styles['chat-add-menu-text']}>
                <span>Images</span>
                <span className={styles['chat-add-menu-hint']}>PNG, JPG, WebP, GIF</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={styles['chat-add-menu-item']}
              onClick={() => openFilePicker(fileInputRef.current)}
            >
              <i className="fa-solid fa-paperclip" aria-hidden="true"></i>
              <span className={styles['chat-add-menu-text']}>
                <span>Files</span>
                <span className={styles['chat-add-menu-hint']}>CSV, PDF, text, data…</span>
              </span>
            </button>
            <div className={styles['chat-add-menu-sep']} role="separator" />
            <span className={styles['chat-add-menu-label']}>Commands</span>
            <button
              type="button"
              role="menuitem"
              className={styles['chat-add-menu-item']}
              onClick={commandItem}
            >
              <i className="fa-solid fa-slash" aria-hidden="true"></i>
              <span className={styles['chat-add-menu-text']}>
                <span>Slash commands</span>
                <span className={styles['chat-add-menu-hint']}>/intraday, /price, /newsintel…</span>
              </span>
            </button>
          </div>
        )}

        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={handleFileInput}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={handleFileInput}
        />

        {input.startsWith('/') && !input.includes(' ') && (
          <div className={styles['chat-slash-menu']} role="listbox" aria-label="Commands">
            {slashCommands
              .filter(c => c.cmd.startsWith(input) || c.title.toLowerCase().startsWith(input.slice(1).toLowerCase()))
              .map(item => (
                <button
                  key={item.cmd}
                  type="button"
                  role="option"
                  aria-selected="false"
                  onClick={() => { setInput(item.cmd); textareaRef.current?.focus(); }}
                  className={styles['chat-slash-item']}
                >
                  <span className={styles['chat-slash-item-icon']}>
                    <i className={`fa-solid ${item.icon}`}></i>
                  </span>
                  <span className={styles['chat-slash-item-text']}>
                    <span className={styles['chat-slash-item-title']}>{item.title}</span>
                    <span className={styles['chat-slash-item-desc']}>{item.desc}</span>
                  </span>
                </button>
              ))}
          </div>
        )}

        {pickerOpen && (
          <div className={styles['chat-slash-menu']} role="listbox" aria-label="Tickers">
            {!tickerQuery ? (
              <div className={styles['chat-slash-hint']}>
                {tickerSearching ? 'Searching…' : `Type a ticker or company name — ↑ ↓ to browse, Enter to pick.`}
              </div>
            ) : tickerResults.length === 0 ? (
              <div className={styles['chat-slash-hint']}>
                {tickerSearching ? 'Searching…' : `No ticker matches “${tickerQuery}”.`}
              </div>
            ) : (
              <>
                {tickerResults.map((result, idx) => (
                  <button
                    key={`${result.symbol}-${result.exchange ?? ''}`}
                    type="button"
                    role="option"
                    aria-selected={idx === tickerHighlight}
                    onMouseEnter={() => setTickerHighlight(idx)}
                    onClick={() => selectTicker(result.symbol)}
                    className={`${styles['chat-slash-item']}${idx === tickerHighlight ? ` ${styles['chat-slash-item-active']}` : ''}`}
                  >
                    <span className={styles['chat-slash-item-icon']}>
                      <i className="fa-solid fa-tag"></i>
                    </span>
                    <span className={styles['chat-slash-item-text']}>
                      <span className={styles['chat-slash-item-title']}>{result.symbol}</span>
                      <span className={styles['chat-slash-item-desc']}>
                        {result.name}
                        {result.exchange ? ` · ${result.exchange}` : ''}
                      </span>
                    </span>
                    <span className={styles['chat-slash-item-market']}>
                      {SYMBOL_MARKET_LABEL[(result.market as SymbolMarket) ?? 'other']}
                    </span>
                  </button>
                ))}
                <div ref={tickerLoadMoreRef} />
                {tickerSearch.hasMore && (
                  <button
                    type="button"
                    className={styles['chat-slash-more']}
                    onClick={tickerSearch.loadMore}
                    disabled={tickerSearch.isLoadingMore}
                  >
                    {tickerSearch.isLoadingMore
                      ? 'Loading…'
                      : `Load more · ${tickerResults.length}/${tickerSearch.total}`}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {(attachments.length > 0 || attachmentNotice) && (
          <div className={styles['chat-attachment-area']}>
            {attachmentNotice && (
              <div className={styles['chat-attachment-notice']} role="status">
                <i className="fa-solid fa-circle-info" aria-hidden="true"></i>
                <span>{attachmentNotice}</span>
                <button
                  type="button"
                  className={styles['chat-attachment-notice-dismiss']}
                  onClick={onDismissAttachmentNotice}
                  aria-label="Dismiss attachment notice"
                >
                  <i className="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
            )}

            {attachments.length > 0 && (
              <div className={styles['chat-attachment-rail']} aria-label="Attachments">
                {attachments.map((item) => item.kind === 'image' ? (
                  <div key={item.key} className={styles['chat-attachment-item']}>
                    <button
                      type="button"
                      className={styles['chat-attachment-thumb']}
                      onClick={() => {
                        if (item.status === 'ready') setPreviewAttachment(item);
                      }}
                      disabled={item.status !== 'ready'}
                      title={item.status === 'ready' ? `Preview ${item.name}` : item.name}
                      aria-label={`Preview ${item.name}`}
                    >
                      {item.previewUrl
                        ? <img src={item.previewUrl} alt={item.name} />
                        : <i className="fa-regular fa-image" aria-hidden="true"></i>}
                    </button>
                    {item.status === 'uploading' && (
                      <div className={styles['chat-attachment-overlay']} aria-label="Uploading">
                        <span className="spinner spinner-sm"></span>
                      </div>
                    )}
                    {item.status === 'error' && (
                      <div className={`${styles['chat-attachment-overlay']} ${styles['chat-attachment-overlay-error']}`}>
                        <button
                          type="button"
                          className={styles['chat-attachment-retry']}
                          onClick={() => onRetryAttachment(item.key)}
                          title={item.error || 'Upload failed'}
                        >
                          Retry
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className={styles['chat-attachment-remove']}
                      onClick={() => onRemoveAttachment(item.key)}
                      aria-label={`Remove ${item.name}`}
                      title="Remove attachment"
                    >
                      <i className="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                  </div>
                ) : (
                  <div
                    key={item.key}
                    className={`${styles['chat-attachment-card']}${item.status === 'error' ? ` ${styles['chat-attachment-card-error']}` : ''}`}
                    title={item.name}
                  >
                    <span className={styles['chat-attachment-card-icon']}>
                      <i className={attachmentIconClass(item.name)} aria-hidden="true"></i>
                    </span>
                    <span className={styles['chat-attachment-card-body']}>
                      <span className={styles['chat-attachment-name']}>{item.name}</span>
                      {item.status === 'uploading' ? (
                        <span className={styles['chat-attachment-meta']}>Uploading…</span>
                      ) : item.status === 'error' ? (
                        <span className={`${styles['chat-attachment-meta']} ${styles['chat-attachment-meta-error']}`}>
                          {item.error || 'Upload failed'}
                        </span>
                      ) : (
                        <span className={styles['chat-attachment-meta']}>{formatAttachmentBytes(item.bytes)}</span>
                      )}
                      {item.status === 'error' && (
                        <button
                          type="button"
                          className={styles['chat-attachment-retry']}
                          onClick={() => onRetryAttachment(item.key)}
                        >
                          Retry
                        </button>
                      )}
                    </span>
                    <button
                      type="button"
                      className={styles['chat-attachment-remove']}
                      onClick={() => onRemoveAttachment(item.key)}
                      aria-label={`Remove ${item.name}`}
                      title="Remove attachment"
                    >
                      <i className="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {imagesNotVisible && (
              <div className={styles['chat-attachment-hint']} role="status">
                <i className="fa-solid fa-eye-slash" aria-hidden="true"></i>
                {activeModel} accepts text only — attached images will be visible here but omitted from its context.
              </div>
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className={styles['chat-composer-textarea']}
          placeholder={tickerPrompt ? `Ticker for /${tickerPrompt.cmd} — symbol or company name` : "Write a message or type '/' for commands..."}
          value={input}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={(event) => {
            const files = event.clipboardData?.files;
            if (files && files.length > 0) {
              event.preventDefault();
              onAddFiles(files);
            }
          }}
        />

        <div className={styles['chat-composer-footer']}>
          <div className={styles['chat-composer-footer-left']}>
            <button
              type="button"
              ref={addButtonRef}
              className={styles['chat-composer-action-btn']}
              onClick={() => setAddMenuOpen((prev) => !prev)}
              title="Add files or run commands"
              aria-label="Add files or run commands"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
            >
              <i className="fa-solid fa-plus" style={{ fontSize: '12px' }}></i>
            </button>
          </div>

          <div className={styles['chat-composer-footer-right']}>
            <ChatEffortPicker />
            <ChatRiskPicker />
            <ChatModelPicker />
            <button
              type="button"
              className={`${styles['chat-composer-send-btn']} ${loading ? 'active is-stop' : canSend ? 'active' : ''}${stopping ? ' is-stopping' : ''}`}
              onClick={() => {
                if (loading) {
                  onStop();
                } else {
                  onSend();
                }
              }}
              disabled={sendBlocked}
              title={
                loading
                  ? (stopping ? 'Stopping…' : 'Stop generation (Esc)')
                  : attachmentsUploading
                    ? 'Waiting for attachments to finish uploading'
                    : attachmentBlocked
                      ? 'Retry or remove the failed attachment first'
                      : 'Send message (Enter)'
              }
              aria-label={loading ? (stopping ? 'Stopping generation' : 'Stop generation') : 'Send message'}
              aria-busy={loading}
            >
              {loading ? (
                <i className={stopping ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-stop'} style={{ fontSize: '12px' }}></i>
              ) : (
                <i className="fa-solid fa-arrow-up" style={{ fontSize: '13px' }}></i>
              )}
            </button>
          </div>
        </div>

        {dragActive && (
          <div className={styles['chat-drop-overlay']} aria-hidden="true">
            <i className="fa-solid fa-paperclip"></i>
            <span>Drop files to attach</span>
          </div>
        )}
      </div>

      {previewAttachment && (
        <AttachmentLightbox
          src={previewAttachment.previewUrl ?? ''}
          alt={previewAttachment.name}
          onClose={() => setPreviewAttachment(null)}
        />
      )}
    </>
  );
}
