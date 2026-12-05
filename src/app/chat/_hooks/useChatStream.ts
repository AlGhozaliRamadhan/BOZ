import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useRouter } from 'next/navigation';
import { getEffort } from '@/shared/chat-options';
import type { ToolResult } from '@/shared/chat-tool-results';
import {
  flushStreamProgress,
  getStreamSnapshot,
  isStreamActive,
  startStream,
  stopStream,
  subscribeToStream,
  type StreamRetryState,
  type ThoughtStep,
  type StreamSnapshot,
} from '../_lib/chat-stream-manager';
import { createSessionId, sessionNeedsTitle } from '../_lib/chat-ids';
import { findInterruptedRun } from '@/shared/chat-interrupted';
import {
  announceSessionsChanged,
  defaultSessionStorage,
  readSession,
  readSessions,
  reconcileInterruptedSessions,
  writeSessions,
} from '../_lib/chat-sessions';
import type { ChatMessage } from '../_lib/chat-types';
import type { ChatAttachmentRef } from '@/shared/chat-attachments';

/**
 * Title requests in flight, module scope so concurrent hook instances (Strict
 * Mode remounts, reattach races) never double-fire for one session. Entries
 * are always removed in a `finally`, so a failed request stays retryable.
 */
const inFlightTitleRequests = new Set<string>();

interface UseChatStreamArgs {
  chatId?: string;
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  input: string;
  setInput: (value: string) => void;
  persistSession: (id: string, msgs: ChatMessage[]) => void;
  requestSessionTitle: (id: string, msgs: ChatMessage[], model: string) => void;
  focusComposer: () => void;
  resetSignal: number;
}

export function useChatStream({
  chatId,
  messages,
  setMessages,
  input,
  setInput,
  persistSession,
  requestSessionTitle,
  focusComposer,
  resetSignal,
}: UseChatStreamArgs) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingStep, setLoadingStep] = useState(0);
  const [loadingType, setLoadingType] = useState<string | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamSteps, setStreamSteps] = useState<ThoughtStep[]>([]);
  const [toolStatuses, setToolStatuses] = useState<ToolResult[]>([]);
  const [streamRetry, setStreamRetry] = useState<StreamRetryState | null>(null);
  const [reasoningActive, setReasoningActive] = useState(false);
  const [activeModel, setActiveModel] = useState('');
  const [activeProvider, setActiveProvider] = useState('');

  const chatIdRef = useRef<string | undefined>(chatId);
  chatIdRef.current = chatId;
  const activeModelRef = useRef('');
  activeModelRef.current = activeModel;

  // Id minted for a fresh chat before the route updates to /chat/[id].
  // Lets stop + reattach logic target the right session during the gap.
  const pendingSessionRef = useRef<string | null>(null);
  // The session the live-bubble state below belongs to. Every write into
  // streamingContent/streamSteps/… must prove it belongs to THIS session
  // before it lands, so one chat's cancelled or background generation can
  // never paint its text, thoughts, or spinner into another chat's view —
  // including shapes of the bug that have not reproduced yet.
  const viewSessionRef = useRef<string | null>(null);
  // Mirrors `stopping` state for idempotent stop clicks without impure updaters.
  const stoppingRef = useRef(false);
  // Failsafe: if a stop press never produces a terminal snapshot (hung
  // reader, missed notification), the UI still releases within seconds.
  // The manager settles the stream itself in the background.
  const stopFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearStopFallback = () => {
    if (stopFallbackRef.current) {
      clearTimeout(stopFallbackRef.current);
      stopFallbackRef.current = null;
    }
  };

  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  /** Renders the persisted messages of `id` into hook state. */
  const refreshMessages = useCallback((id: string | undefined | null) => {
    if (typeof window === 'undefined') return;
    if (!id) {
      // Functional guards: a fresh `[]` is a new reference every time, so an
      // unconditional setMessages([]) re-renders even when already empty and
      // retriggers the attach effect -> "Maximum update depth exceeded" on /chat.
      setMessages((prev) => (prev.length === 0 ? prev : []));
      setStreamingContent((prev) => (prev === '' ? prev : ''));
      setStreamSteps((prev) => (prev.length === 0 ? prev : []));
      setToolStatuses((prev) => (prev.length === 0 ? prev : []));
      setStreamRetry((prev) => (prev === null ? prev : null));
      setReasoningActive((prev) => (prev === false ? prev : false));
      return;
    }
    try {
      const session = readSession(defaultSessionStorage(), id);
      if (session && id === (chatIdRef.current ?? pendingSessionRef.current)) {
        setMessages(session.messages);
      }
    } catch (e) {
      console.error('Failed to load chat session', e);
    }
  }, [setMessages]);

  /**
   * Drops the previous attempt's live-bubble state. A retry (or a new turn)
   * must open an empty bubble at the bottom of the thread — never the last
   * run's text and thought accordion carried over.
   */
  const resetStreamingState = useCallback(() => {
    setStreamingContent((prev) => (prev === '' ? prev : ''));
    setStreamSteps((prev) => (prev.length === 0 ? prev : []));
    setToolStatuses((prev) => (prev.length === 0 ? prev : []));
    setStreamRetry((prev) => (prev === null ? prev : null));
    setReasoningActive((prev) => (prev === false ? prev : false));
  }, []);

  /**
   * The per-session wall around the live-bubble state.
   *
   * The hook renders one shared track of first-turn streaming variables, and
   * generations live in the module-level manager keyed per session. A frame
   * may drive this view's live bubble only when its session is the one this
   * view is rendering; anything else (a late frame from a previous chat, a
   * stray replay after a reroute) is dropped here. This is the guarantee that
   * a cancelled turn in one chat can never show up as thinking in another.
   */
  const applySessionSnapshot = useCallback((sessionId: string | null, snapshot: StreamSnapshot | null) => {
    if ((sessionId ?? null) !== (viewSessionRef.current ?? null)) return;
    if (!snapshot) {
      resetStreamingState();
      return;
    }
    setStreamingContent(snapshot.content);
    setStreamSteps(snapshot.steps);
    setToolStatuses(snapshot.tools);
    setStreamRetry(snapshot.retry ?? null);
    setReasoningActive(snapshot.reasoningActive ?? false);
    setError(snapshot.status === 'error' ? snapshot.error : null);
    if (snapshot.status !== 'streaming') {
      clearStopFallback();
      stoppingRef.current = false;
      setStopping(false);
    }
  }, [resetStreamingState]);

  /**
   * Requests an AI title when the session still carries its placeholder
   * (first-user-message fallback). Need is derived from stored state, so a
   * request lost to failure, reload, or remount is retried on every later
   * finish until a generated title actually lands and the sidebar updates.
   */
  const requestTitleForSession = useCallback((id: string) => {
    try {
      const need = sessionNeedsTitle(defaultSessionStorage(), id);
      if (!need) return;
      if (inFlightTitleRequests.has(id)) return;
      inFlightTitleRequests.add(id);
      void Promise.resolve(
        requestSessionTitle(id, [need.user, need.assistant], activeModelRef.current),
      ).finally(() => {
        inFlightTitleRequests.delete(id);
      });
    } catch {
      // Title generation is best-effort.
    }
  }, [requestSessionTitle]);

  /** Titles a first exchange whose AI title was lost (e.g. finished in background). */
  const maybeGenerateMissingTitle = useCallback((id: string) => {
    requestTitleForSession(id);
  }, [requestTitleForSession]);

  const loadingMessages = [
    "Fetching real-time market data...",
    "Scanning social sentiment on Reddit and StockTwits...",
    "Calculating technical indicators and moving averages...",
    "Analyzing macro environment and Treasury yields...",
    "Waiting for AI models to synthesize response...",
    "Finalizing trading strategy..."
  ];

  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (loading && loadingType && loadingType.startsWith('/')) {
      interval = setInterval(() => {
        setLoadingStep((prev) => Math.min(prev + 1, loadingMessages.length - 1));
      }, 2500);
    }
    return () => clearInterval(interval);
  }, [loading, loadingType]);

  useEffect(() => {
    resetStreamingState();
    setError(null);
    clearStopFallback();
    stoppingRef.current = false;
    setStopping(false);
  }, [resetSignal, resetStreamingState]);

  // Safety net: a settled stream without a terminal snapshot (e.g. stop on
  // an already-finished session) must never leave "Stopping…" on screen.
  useEffect(() => {
    if (!loading && stoppingRef.current) {
      clearStopFallback();
      stoppingRef.current = false;
      setStopping(false);
    }
  }, [loading]);

  useEffect(() => () => {
    if (stopFallbackRef.current) clearTimeout(stopFallbackRef.current);
  }, []);

  useEffect(() => {
    const loadModel = async () => {
      try {
        const res = await fetch('/api/settings');
        if (!res.ok) return;
        const data = await res.json();
        setActiveModel(data.model || '');
        setActiveProvider(data.provider || '');
      } catch {
        // keep last known model
      }
    };
    loadModel();
    window.addEventListener('boz_settings_updated', loadModel);
    return () => window.removeEventListener('boz_settings_updated', loadModel);
  }, []);

  // Attaches this view to the manager-owned stream for the current session.
  // Navigation only drops this subscription — the stream keeps running in the
  // background, persists progress, and finishes on its own. Returning
  // reattaches to the live snapshot or the persisted result. Cleanup
  // unsubscribes; it must NEVER abort (only the stop button aborts).
  useEffect(() => {
    if (chatId) pendingSessionRef.current = null;
    const targetId = chatId ?? pendingSessionRef.current;
    if (typeof window === 'undefined') return undefined;

    // Session switch flips the ownership wall FIRST, then clears every piece
    // of state the previous session could have left: no streaming text, no
    // thoughts, no tool rows, no retry countdown, no error toast, no
    // "Stopping…" — and no live bubble without a live frame of this session.
    // Switching chats must land the user in a clean view, since the manager
    // keeps other sessions' generations alive and keyed on their own ids.
    viewSessionRef.current = targetId ?? null;
    resetStreamingState();
    setError(null);
    clearStopFallback();
    stoppingRef.current = false;
    setStopping(false);

    // Real app quits / reloads leave streaming rows with no live runner.
    // Reconcile is idempotent and skips every session with a live stream.
    try {
      const storage = defaultSessionStorage();
      const reconciled = reconcileInterruptedSessions(readSessions(storage), isStreamActive);
      if (reconciled.changed) {
        writeSessions(storage, reconciled.sessions);
        announceSessionsChanged();
      }
    } catch {
      // Reconciliation is best-effort; the view still renders below.
    }

    refreshMessages(targetId);
    const live = targetId ? getStreamSnapshot(targetId) : null;
    applySessionSnapshot(targetId ?? null, live);
    setLoading(live?.status === 'streaming');
    if (live && live.status !== 'streaming') {
      refreshMessages(targetId);
      // A background finish while unmounted still deserves an AI title.
      // Need is storage-derived, so this also retries titles lost earlier.
      if (targetId) {
        maybeGenerateMissingTitle(targetId);
      }
    }

    if (!targetId) return undefined;
    const observedId = targetId;
    const flushOnHide = () => {
      flushStreamProgress(observedId);
    };
    window.addEventListener('pagehide', flushOnHide);
    document.addEventListener('visibilitychange', flushOnHide);
    const unsubscribe = subscribeToStream(observedId, (next) => {
      if (observedId !== (chatIdRef.current ?? pendingSessionRef.current)) return;
      applySessionSnapshot(observedId, next);
      setLoading(next.status === 'streaming');
      if (next.status === 'streaming') return;
      refreshMessages(observedId);
      // Every finish re-checks: a still-untitled session gets its AI title
      // requested again until a generated title actually lands.
      maybeGenerateMissingTitle(observedId);
    });
    return () => {
      window.removeEventListener('pagehide', flushOnHide);
      document.removeEventListener('visibilitychange', flushOnHide);
      unsubscribe();
    };
  }, [chatId, refreshMessages, applySessionSnapshot, maybeGenerateMissingTitle, resetStreamingState]);

  // Only the stop button aborts a generation. Unmounting (dashboard
  // navigation, accidental exit) merely drops the UI subscription — the
  // manager-owned stream keeps running and finishes on its own.
  // The button always responds: a live stream is aborted (idempotent —
  // repeat clicks are ignored), a dead spinner with no live stream is
  // healed at once, and a fallback releases the UI even if no terminal
  // snapshot ever arrives.
  const stopStreaming = useCallback(() => {
    const targetId = chatIdRef.current ?? pendingSessionRef.current;
    if (!targetId || !isStreamActive(targetId)) {
      clearStopFallback();
      stoppingRef.current = false;
      setStopping(false);
      setLoading(false);
      return false;
    }
    if (stoppingRef.current) return true;
    stoppingRef.current = true;
    const aborted = stopStream(targetId);
    if (!aborted) {
      stoppingRef.current = false;
      return false;
    }
    setStopping(true);
    clearStopFallback();
    stopFallbackRef.current = setTimeout(() => {
      stopFallbackRef.current = null;
      stoppingRef.current = false;
      setStopping(false);
      const current = chatIdRef.current ?? pendingSessionRef.current;
      if (current && !isStreamActive(current)) setLoading(false);
    }, 6000);
    return true;
  }, []);

  const sendMessage = async (
    override?: string,
    attachments?: ChatAttachmentRef[],
  ): Promise<boolean> => {
    // Manager state is the single-flight source of truth, not view-local
    // loading: a remounted view can have loading=false while a background
    // generation is still running. Never persist a second user turn while
    // streaming — just reattach to the live snapshot.
    const liveTarget = chatIdRef.current ?? pendingSessionRef.current;
    if (liveTarget && isStreamActive(liveTarget)) {
      const snapshot = getStreamSnapshot(liveTarget);
      applySessionSnapshot(liveTarget, snapshot);
      setLoading(snapshot?.status === 'streaming');
      return false;
    }
    if (loading) return false;
    const readyAttachments = attachments?.length ? attachments : undefined;
    if (!override && !input.trim() && !readyAttachments) return false;

    const command = (override ?? input).trim();
    const sentAt = Date.now();
    const thread = messagesRef.current;
    const userMessage: ChatMessage = {
      role: 'user',
      content: command,
      createdAt: sentAt,
      ...(readyAttachments ? { attachments: readyAttachments } : {}),
    };
    const updatedMessages = [...thread, userMessage];
    setMessages(updatedMessages);
    setInput('');
    setLoading(true);
    clearStopFallback();
    stoppingRef.current = false;
    setStopping(false);
    setLoadingStep(0);
    setLoadingType(command.toLowerCase());
    setError(null);
    // The new generation owns the live bubble: clear the previous attempt's
    // text and thoughts before the manager publishes its empty snapshot.
    resetStreamingState();

    // Persist the user message, then hand the generation to the module-level
    // stream manager. From here the reply survives unmount: progress is
    // persisted to the session store and this view reattaches on remount.
    let targetId = chatIdRef.current;
    try {
      if (!targetId) {
        targetId = createSessionId();
        pendingSessionRef.current = targetId;
        // The minted id owns the live bubble from here — before the route
        // catches up — so the reattach fallback below passes the wall.
        viewSessionRef.current = targetId;
        persistSession(targetId, updatedMessages);
        router.replace('/chat/' + targetId);
      } else {
        persistSession(targetId, updatedMessages);
      }

      const history = thread.map(({ role, content, attachments: turnAttachments }) => ({
        role,
        content,
        ...(turnAttachments?.length ? { attachments: turnAttachments } : {}),
      }));
      const started = startStream({
        sessionId: targetId,
        command,
        history,
        attachments: readyAttachments,
        effort: getEffort(),
        // The Deep Think toggle was removed: the effort tier alone now governs
        // verification passes (Low runs single-pass). Thinking itself stays on
        // — it is what feeds the thinking panel.
        thinking: true,
        model: activeModelRef.current || undefined,
        startedAt: sentAt,
        // A run that died mid-answer already paid for its research. Hand it to
        // the engine so this turn continues instead of re-deriving it.
        interrupted: findInterruptedRun(thread) ?? undefined,
      });
      if (!started) {
        // A generation is already running for this session — just attach to it.
        const snapshot = getStreamSnapshot(targetId);
        applySessionSnapshot(targetId, snapshot);
        setLoading(snapshot?.status === 'streaming');
      }
    } catch (err) {
      console.error('Failed to start chat generation', err);
      setLoading(false);
      return false;
    } finally {
      focusComposer();
    }
    return true;
  };

  /** Re-issues the last user prompt after an error/interrupt (terminal states never auto-resume). */
  const retryLastGeneration = useCallback(() => {
    const targetId = chatIdRef.current ?? pendingSessionRef.current;
    if (!targetId || isStreamActive(targetId)) return;
    const session = readSession(defaultSessionStorage(), targetId);
    const thread = session?.messages ?? messagesRef.current;
    const lastUserIndex = [...thread].map((m) => m.role).lastIndexOf('user');
    if (lastUserIndex < 0) return;
    const lastUser = thread[lastUserIndex];
    const command = lastUser.content;
    const attachments = lastUser.attachments;
    const history = thread.slice(0, lastUserIndex).map(({ role, content, attachments: turnAttachments }) => ({
      role,
      content,
      ...(turnAttachments?.length ? { attachments: turnAttachments } : {}),
    }));
    // The paused answer is stripped from history (so the model never reads
    // BOZ's own "Response paused" notice), but its research and partial text
    // travel separately: a retry continues that work instead of repeating it.
    const interrupted = findInterruptedRun(thread);
    // Retry re-answers the SAME turn, so it belongs in the same bubble. Passing
    // the failed message's index makes the manager drop it before appending,
    // exactly like Continue does: a second failure lands on the same bubble
    // instead of stacking another "Response paused." card under the last one.
    const failedIndex = thread.length - 1;
    const retryInPlace = thread[failedIndex]?.role === 'assistant'
      ? { index: failedIndex, content: '' }
      : undefined;
    setLoading(true);
    clearStopFallback();
    stoppingRef.current = false;
    setStopping(false);
    setLoadingStep(0);
    setLoadingType(command.toLowerCase());
    setError(null);
    resetStreamingState();
    try {
      const started = startStream({
        sessionId: targetId,
        command,
        history,
        attachments,
        effort: getEffort(),
        // Same policy as a fresh send: effort tier governs the passes.
        thinking: true,
        model: activeModelRef.current || undefined,
        startedAt: Date.now(),
        continueFrom: retryInPlace,
        interrupted: interrupted ?? undefined,
      });
      if (!started) {
        const snapshot = getStreamSnapshot(targetId);
        applySessionSnapshot(targetId, snapshot);
        setLoading(snapshot?.status === 'streaming');
      } else {
        // The manager dropped the paused bubble and seeded the live one in its
        // place. Re-read the thread now, or the view keeps rendering the old
        // notice above the retry — the stacking this removes.
        refreshMessages(targetId);
      }
    } catch (err) {
      console.error('Failed to retry chat generation', err);
      setLoading(false);
    }
  }, [applySessionSnapshot, refreshMessages, resetStreamingState]);

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const terminalAssistantReply =
    !loading &&
    !!lastMessage &&
    lastMessage.role === 'assistant' &&
    (lastMessage.status === 'error' ||
      lastMessage.status === 'interrupted' ||
      lastMessage.status === 'cancelled') &&
    !(chatIdRef.current && isStreamActive(chatIdRef.current));

  /**
   * Resumes a truncated answer where it stopped, healing its bubble instead of
   * adding another one. Only meaningful when the run produced real text: a
   * pause with no output has nothing to continue and Retry is the right move.
   */
  const continueLastGeneration = useCallback(() => {
    const targetId = chatIdRef.current ?? pendingSessionRef.current;
    if (!targetId || isStreamActive(targetId)) return;
    const session = readSession(defaultSessionStorage(), targetId);
    const thread = session?.messages ?? messagesRef.current;
    const partial = thread[thread.length - 1]?.partial?.trim();
    if (!partial) return;

    const assistantIndex = thread.length - 1;
    // Everything before the truncated answer — the paused bubble itself is
    // never replayed as context, or the model would read its own notice.
    const history = thread.slice(0, assistantIndex).map(({ role, content, attachments }) => ({
      role,
      content,
      ...(attachments?.length ? { attachments } : {}),
    }));
    const command = [...thread.slice(0, assistantIndex)].reverse().find((m) => m.role === 'user')?.content ?? '';

    setLoading(true);
    clearStopFallback();
    stoppingRef.current = false;
    setStopping(false);
    setLoadingStep(0);
    setLoadingType(command.toLowerCase());
    setError(null);
    resetStreamingState();
    try {
      const started = startStream({
        sessionId: targetId,
        command,
        history,
        effort: getEffort(),
        // Same policy as a fresh send: effort tier governs the passes.
        thinking: true,
        model: activeModelRef.current || undefined,
        startedAt: Date.now(),
        continueFrom: { index: assistantIndex, content: partial },
      });
      if (!started) {
        const snapshot = getStreamSnapshot(targetId);
        applySessionSnapshot(targetId, snapshot);
        setLoading(snapshot?.status === 'streaming');
      } else {
        // The manager dropped the truncated bubble and seeded the healed one
        // with the partial text. Re-read the thread now, or the view keeps
        // rendering the old paused bubble above a duplicate of the same text.
        refreshMessages(targetId);
      }
    } catch (err) {
      console.error('Failed to continue chat generation', err);
      setLoading(false);
    }
  }, [applySessionSnapshot, refreshMessages, resetStreamingState]);

  const showRetry = terminalAssistantReply;
  const showContinue = terminalAssistantReply && !!lastMessage?.partial?.trim();

  return {
    loading,
    stopping,
    error,
    setError,
    loadingStep,
    loadingType,
    streamingContent,
    streamSteps,
    toolStatuses,
    streamRetry,
    reasoningActive,
    activeModel,
    activeProvider,
    sendMessage,
    stopStreaming,
    retryLastGeneration,
    continueLastGeneration,
    showRetry,
    showContinue,
  };
}
