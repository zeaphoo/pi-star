"use client";

import { memo, useEffect, useRef, useState, useCallback, useMemo, type RefObject } from "react";
import ReactMarkdown, { type Options as ReactMarkdownOptions } from "react-markdown";
import {
  markdownRemarkPlugins,
  normalizeDisplayMath,
  rehypeMath,
} from "@/lib/markdown";
import { isHiddenMessage, isMessageGroupAnchor, splitFinalAssistantBlocks } from "@/lib/message-display";
import { loadMinimapOutlineOpen, saveMinimapOutlineOpen } from "@/lib/minimap-outline";
import { listenForPanelEscape } from "@/lib/stacked-dialog";
import type { AgentMessage, AssistantMessage, CustomMessage, TextContent, UserMessage } from "@/lib/types";
import { subagentNotificationLabel } from "@/lib/subagent-report";
import { useI18n } from "@/hooks/useI18n";
import { useMathPlugins } from "@/hooks/useMathPlugins";
import styles from "./ChatMinimap.module.css";
import { EntryLabelIcon } from "./EntryLabel";

interface Props {
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured: it never re-renders the minimap. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: numbers continue from it (#791). */
  turnsBefore: number;
  /** Load the next older page directly, without scrolling the transcript. */
  onLoadEarlier?: () => void;
  loadingEarlier?: boolean;
  /** Each message's entry labels, index for index with `messages`. */
  messageLabels?: readonly (readonly string[] | undefined)[];
}

const MINIMAP_WIDTH = 36;
const MAX_NODE_GAP = 50;
// The outline toggle sits at the top of the rail (6px inset + 30px): nodes start
// below it so the first turn stays visible and clickable.
const MINIMAP_RAIL_TOP = 36 + 12;
const MINIMAP_RAIL_BOTTOM = 12;
const NAVIGATION_ACTIVE_LOCK_MS = 1600;

interface AssistantPreview {
  markdown: string;
  element: HTMLDivElement | null;
}

interface TurnInfo {
  userMessage: UserMessage | CustomMessage;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
  /** pi's entry labels on this turn's messages, in order. */
  labels: string[];
}

interface NodeInfo {
  topRatio: number;
  targetTurn: TurnInfo;
  index: number;
}

export function getUserPreview(
  message: UserMessage | CustomMessage,
  t: (key: string) => string = (key) => key,
): string {
  // A subagent notice's text is model-facing (an instruction prefix and a run
  // header). The outline wants the run's name, not that wrapper.
  if (message.role === "custom") {
    if (message.customType === "compaction") return t("i18n.conversationCompacted");
    const label = subagentNotificationLabel(message);
    if (label) return label;
  }
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** Tool calls in one assistant message. A reply can both answer and call
 *  tools, so this counts blocks rather than text-less messages. */
export function countToolCalls(message: AgentMessage | Partial<AgentMessage>): number {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return 0;
  return message.content.reduce(
    (total, block) => total + (block.type === "toolCall" ? 1 : 0),
    0,
  );
}

function getAssistantAnswerMarkdown(message: AgentMessage | Partial<AgentMessage>): string {
  if (message.role !== "assistant") return "";
  const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
  return answerBlocks
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

function PreviewHeading({
  level,
  children,
  headingIndex,
  onClick,
}: {
  level: 1 | 2 | 3;
  children: React.ReactNode;
  headingIndex: number | null;
  onClick?: (headingIndex: number) => void;
}) {
  return (
    <button
      type="button"
      className={styles.heading}
      data-level={level}
      data-preview-heading-index={headingIndex ?? undefined}
      disabled={headingIndex === null || !onClick}
      onClick={(event) => {
        event.stopPropagation();
        if (headingIndex !== null) onClick?.(headingIndex);
      }}
    >
      {children}
    </button>
  );
}

interface PreviewAstNode {
  type?: string;
  depth?: number;
  value?: string;
  children?: PreviewAstNode[];
  data?: {
    hProperties?: Record<string, unknown>;
  };
}

/**
 * Each Markdown heading's place among the h1-h3 the transcript renders, which is
 * what a jump counts. Headings the outline leaves out count too: one in a quote
 * or a list, and a raw `<h2>`.
 */
function renderedHeadingIndexes(nodes: readonly PreviewAstNode[]): Map<PreviewAstNode, number> {
  const indexes = new Map<PreviewAstNode, number>();
  let next = 0;
  const visit = (node: PreviewAstNode) => {
    // A footnote's text renders at the reply's end.
    if (node.type === "footnoteDefinition") return;
    if (node.type === "heading" && typeof node.depth === "number" && node.depth <= 3) indexes.set(node, next++);
    else if (node.type === "html") next += node.value?.replace(/<!--[\s\S]*?-->/g, "").match(/<h[1-3](?=[\s/>])/gi)?.length ?? 0;
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return indexes;
}

function remarkPreviewOutline() {
  return (tree: { children?: PreviewAstNode[] }) => {
    if (!Array.isArray(tree.children)) return;
    const indexes = renderedHeadingIndexes(tree.children);
    const headings = tree.children.filter((node) => (
      node.type === "heading" && typeof node.depth === "number" && node.depth <= 3
    ));
    if (headings.length > 0) {
      headings.forEach((node) => {
        node.data = {
          ...node.data,
          hProperties: {
            ...node.data?.hProperties,
            "data-preview-heading-index": indexes.get(node),
          },
        };
      });
      tree.children = headings;
      return;
    }
    const firstParagraph = tree.children.find((node) => node.type === "paragraph");
    tree.children = firstParagraph ? [firstParagraph] : [];
  };
}

const previewRemarkPlugins = [
  ...(markdownRemarkPlugins ?? []),
  remarkPreviewOutline,
];
const previewRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeMath,
];

function getPreviewHeadingIndex(node: unknown): number | null {
  const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
  const value = properties?.dataPreviewHeadingIndex ?? properties?.["data-preview-heading-index"];
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

export const AssistantOutline = memo(function AssistantOutline({
  markdown,
  onHeadingClick,
  onAnswerClick,
}: {
  markdown: string;
  onHeadingClick?: (headingIndex: number) => void;
  onAnswerClick?: () => void;
}) {
  const normalizedMarkdown = useMemo(() => normalizeDisplayMath(markdown), [markdown]);
  const rehypePlugins = useMathPlugins(previewRehypePlugins);
  if (!markdown) return null;
  return (
    <div className={styles.outline}>
      <ReactMarkdown
        remarkPlugins={previewRemarkPlugins}
        rehypePlugins={rehypePlugins}
        components={{
          h1: ({ children, node }) => <PreviewHeading level={1} headingIndex={getPreviewHeadingIndex(node)} onClick={onHeadingClick}>{children}</PreviewHeading>,
          h2: ({ children, node }) => <PreviewHeading level={2} headingIndex={getPreviewHeadingIndex(node)} onClick={onHeadingClick}>{children}</PreviewHeading>,
          h3: ({ children, node }) => <PreviewHeading level={3} headingIndex={getPreviewHeadingIndex(node)} onClick={onHeadingClick}>{children}</PreviewHeading>,
          h4: () => null,
          h5: () => null,
          h6: () => null,
          p: ({ children }) => (
            <button
              type="button"
              className={styles.paragraph}
              onClick={onAnswerClick}
            >
              {children}
            </button>
          ),
          blockquote: () => null,
          ul: () => null,
          ol: () => null,
          pre: () => null,
          table: () => null,
          hr: () => null,
          a: ({ children }) => <>{children}</>,
          code: ({ children }) => <>{children}</>,
        }}
      >
        {normalizedMarkdown}
      </ReactMarkdown>
    </div>
  );
});

function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({
    topRatio: 0,
    targetTurn: turn,
    index,
  }));
}

interface NodeLayout {
  nodes: NodeInfo[];
  gap: number;
  fillsHeight: boolean;
}

function layoutNodes(allNodes: NodeInfo[], minimapHeight: number): NodeLayout {
  if (allNodes.length === 0) {
    return { nodes: [], gap: MAX_NODE_GAP, fillsHeight: false };
  }

  const height = Math.max(1, minimapHeight);
  const usableHeight = Math.max(0, height - MINIMAP_RAIL_TOP - MINIMAP_RAIL_BOTTOM);
  if (allNodes.length === 1) {
    return {
      nodes: [{ ...allNodes[0], topRatio: MINIMAP_RAIL_TOP / height }],
      gap: MAX_NODE_GAP,
      fillsHeight: false,
    };
  }

  const naturalGap = usableHeight / (allNodes.length - 1);
  const gap = Math.min(MAX_NODE_GAP, naturalGap);
  return {
    nodes: allNodes.map((node, index) => ({
      ...node,
      topRatio: (MINIMAP_RAIL_TOP + index * gap) / height,
    })),
    gap,
    fillsHeight: naturalGap <= MAX_NODE_GAP,
  };
}

export const ChatMinimap = memo(function ChatMinimap({
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  onLoadEarlier,
  loadingEarlier = false,
  messageLabels,
}: Props) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [allNodes, setAllNodes] = useState<NodeInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [minimapHeight, setMinimapHeight] = useState(600);
  const [outlineOpen, setOutlineOpen] = useState(loadMinimapOutlineOpen);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const allNodesRef = useRef<NodeInfo[]>([]);
  const nodeLayoutRef = useRef<NodeLayout>({
    nodes: [],
    gap: MAX_NODE_GAP,
    fillsHeight: false,
  });
  const outlineListRef = useRef<HTMLDivElement>(null);
  const outlineItemRefs = useRef(new Map<number, HTMLDivElement>());
  const activeNodeLockRef = useRef<{ index: number; until: number } | null>(null);
  const pendingNavigationRef = useRef<{
    nodeIndex: number;
    target: "user" | "assistant" | "heading";
    assistantIndex?: number;
    headingIndex?: number;
  } | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const messageLabelsRef = useRef(messageLabels);
  messageLabelsRef.current = messageLabels;

  const nodeLayout = useMemo(
    () => layoutNodes(allNodes, minimapHeight),
    [allNodes, minimapHeight],
  );
  const { nodes: positionedNodes, gap: nodeGap } = nodeLayout;
  nodeLayoutRef.current = nodeLayout;

  const lockActiveNode = useCallback((index: number) => {
    activeNodeLockRef.current = {
      index,
      until: Date.now() + NAVIGATION_ACTIVE_LOCK_MS,
    };
    setActiveIndex(index);
  }, []);

  const syncActiveNode = useCallback((scrollEl: HTMLDivElement, nextNodes: NodeInfo[]) => {
    const activeLock = activeNodeLockRef.current;
    if (activeLock && Date.now() < activeLock.until) {
      setActiveIndex(activeLock.index);
      return;
    }
    activeNodeLockRef.current = null;

    const measuredNodes = nextNodes.filter((node) => node.targetTurn.scrollTop !== null);
    if (measuredNodes.length === 0) {
      setActiveIndex(null);
      return;
    }
    const focusTop = scrollEl.scrollTop + scrollEl.clientHeight * 0.3;
    const nextActiveNode = measuredNodes.reduce((bestNode, node) => (
      Math.abs((node.targetTurn.scrollTop ?? 0) - focusTop)
        < Math.abs((bestNode.targetTurn.scrollTop ?? 0) - focusTop)
        ? node
        : bestNode
    ), measuredNodes[0]);
    setActiveIndex(nextActiveNode.index);
  }, []);

  const updateScroll = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const scrollable = scrollEl.scrollHeight - scrollEl.clientHeight;
    const currentNodes = allNodesRef.current;
    setVisible(scrollable > 20);
    syncActiveNode(scrollEl, currentNodes);
  }, [scrollContainer, syncActiveNode]);

  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      const scrollEl = scrollContainer.current;
      const minimapEl = containerRef.current;
      if (!scrollEl || !minimapEl) return;

      const refs = messageRefs.current;
      const containerRect = scrollEl.getBoundingClientRect();
      const turns: TurnInfo[] = [];
      let refIndex = 0;
      let currentTurn: TurnInfo | null = null;

      const streamingMessage = getStreamingMessage();
      const allMessages: (AgentMessage | Partial<AgentMessage>)[] = streamingMessage
        ? [...messagesRef.current, streamingMessage]
        : messagesRef.current;
      const messageLabels = messageLabelsRef.current;
      for (const [messageIndex, message] of allMessages.entries()) {
        const isAnchor = isMessageGroupAnchor(message);
        const labels = messageLabels?.[messageIndex];
        if (!isAnchor && message.role !== "assistant") {
          // Its labels count in its turn (a reply, a tool result, a custom notice).
          if (labels && currentTurn) currentTurn.labels.push(...labels);
          continue;
        }
        const element = isHiddenMessage(message) ? null : refs?.[refIndex];
        if (!isHiddenMessage(message)) refIndex++;

        if (isAnchor) {
          currentTurn = null;
          const elementRect = element?.getBoundingClientRect();
          currentTurn = {
            userMessage: message as UserMessage | CustomMessage,
            assistantPreviews: [],
            scrollTop: elementRect
              ? elementRect.top - containerRect.top + scrollEl.scrollTop
              : null,
            toolCount: 0,
            labels: labels ? [...labels] : [],
          };
          turns.push(currentTurn);
          continue;
        }

        if (!currentTurn) continue;
        if (labels) currentTurn.labels.push(...labels);
        currentTurn.toolCount += countToolCalls(message);
        const answerMarkdown = getAssistantAnswerMarkdown(message);
        if (answerMarkdown) {
          currentTurn.assistantPreviews.push({
            markdown: answerMarkdown,
            element,
          });
        }
      }

      const nextNodes = createTurnNodes(turns);
      setMinimapHeight(minimapEl.clientHeight);
      allNodesRef.current = nextNodes;
      setAllNodes(nextNodes);
      setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
      syncActiveNode(scrollEl, nextNodes);

      const pendingNavigation = pendingNavigationRef.current;
      const pendingNode = pendingNavigation
        ? nextNodes[pendingNavigation.nodeIndex]
        : null;
      if (pendingNavigation && pendingNode) {
        const assistant = pendingNavigation.assistantIndex === undefined
          ? null
          : pendingNode.targetTurn.assistantPreviews[pendingNavigation.assistantIndex];
        let targetTop: number | null = pendingNode.targetTurn.scrollTop;
        if (pendingNavigation.target === "assistant") {
          const assistantRect = assistant?.element?.getBoundingClientRect();
          targetTop = assistantRect
            ? assistantRect.top - containerRect.top + scrollEl.scrollTop
            : null;
        } else if (pendingNavigation.target === "heading") {
          const heading = (
            pendingNavigation.headingIndex === undefined
              ? null
              : assistant?.element
                ?.querySelectorAll<HTMLElement>("h1, h2, h3")
                .item(pendingNavigation.headingIndex)
          );
          const headingRect = heading?.getBoundingClientRect();
          targetTop = headingRect
            ? headingRect.top - containerRect.top + scrollEl.scrollTop
            : null;
        }
        if (targetTop === null) return;
        pendingNavigationRef.current = null;
        lockActiveNode(pendingNode.index);
        const targetOffset = scrollEl.clientHeight * 0.3;
        scrollEl.scrollTo({ top: Math.max(0, targetTop - targetOffset), behavior: "smooth" });
      }
    }, 150);
  }, [getStreamingMessage, lockActiveNode, messageRefs, scrollContainer, syncActiveNode]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    el.addEventListener("scroll", updateScroll, { passive: true });
    return () => el.removeEventListener("scroll", updateScroll);
  }, [scrollContainer, updateScroll]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      updateScroll();
    };
    const ro = new ResizeObserver(syncLayout);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    syncLayout();
    return () => {
      ro.disconnect();
      if (measureThrottleRef.current) {
        clearTimeout(measureThrottleRef.current);
        measureThrottleRef.current = null;
      }
    };
  }, [measureNodes, scrollContainer, updateScroll]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      measureNodes();
      updateScroll();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, messageLabels, measureNodes, updateScroll]);

  const scrollToNode = useCallback((node: NodeInfo, behavior: ScrollBehavior) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    lockActiveNode(node.index);
    if (node.targetTurn.scrollTop === null) {
      pendingNavigationRef.current = { nodeIndex: node.index, target: "user" };
      onRevealHistory();
      return;
    }
    const targetTop = Math.max(
      0,
      node.targetTurn.scrollTop - scrollEl.clientHeight * 0.3,
    );
    scrollEl.scrollTo({ top: targetTop, behavior });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const scrollToAssistant = useCallback((node: NodeInfo, assistantIndex: number) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const assistantElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!assistantElement) {
      pendingNavigationRef.current = {
        nodeIndex: node.index,
        target: "assistant",
        assistantIndex,
      };
      onRevealHistory();
      return;
    }
    const containerRect = scrollEl.getBoundingClientRect();
    const assistantRect = assistantElement.getBoundingClientRect();
    const targetTop = (
      assistantRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const findNearestNode = useCallback((ratio: number): NodeInfo | null => {
    const { nodes, gap, fillsHeight } = nodeLayoutRef.current;
    const height = containerRef.current?.clientHeight ?? 0;
    if (nodes.length === 0 || height <= 0) return null;

    const pointerY = Math.max(0, Math.min(height, ratio * height));
    const firstNodeY = nodes[0].topRatio * height;
    const rawIndex = gap > 0 ? Math.round((pointerY - firstNodeY) / gap) : 0;
    const nodeIndex = Math.max(0, Math.min(nodes.length - 1, rawIndex));
    const nearestNode = nodes[nodeIndex];

    if (!fillsHeight) {
      const nodeY = nearestNode.topRatio * height;
      const hitRadius = Math.max(10, gap / 2);
      if (Math.abs(pointerY - nodeY) > hitRadius) return null;
    }
    return nearestNode;
  }, []);

  const scrollToHeading = useCallback((
    node: NodeInfo,
    assistantIndex: number,
    headingIndex: number,
  ) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const answerElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!answerElement) {
      pendingNavigationRef.current = {
        nodeIndex: node.index,
        target: "heading",
        assistantIndex,
        headingIndex,
      };
      onRevealHistory();
      return;
    }
    const heading = answerElement.querySelectorAll<HTMLElement>("h1, h2, h3").item(headingIndex);
    if (!heading) return;
    const containerRect = scrollEl.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    const targetTop = (
      headingRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const setOutline = useCallback((open: boolean) => {
    saveMinimapOutlineOpen(open);
    setOutlineOpen(open);
  }, []);

  const toggleOutline = useCallback(() => {
    setOutlineOpen((current) => {
      const next = !current;
      saveMinimapOutlineOpen(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!outlineOpen) return;
    return listenForPanelEscape(document, () => setOutline(false));
  }, [outlineOpen, setOutline]);

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!visible) return;

    draggingRef.current = true;
    const rect = event.currentTarget.getBoundingClientRect();
    const jumpToPointer = (clientY: number, behavior: ScrollBehavior) => {
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const node = findNearestNode(ratio);
      if (node) {
        scrollToNode(node, behavior);
      }
    };

    jumpToPointer(event.clientY, "smooth");
    const onMove = (moveEvent: MouseEvent) => {
      if (!draggingRef.current) return;
      jumpToPointer(moveEvent.clientY, "auto");
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [findNearestNode, scrollToNode, visible]);

  useEffect(() => {
    if (!outlineOpen || activeIndex === null) return;
    const list = outlineListRef.current;
    const item = outlineItemRefs.current.get(activeIndex);
    if (!list || !item) return;
    const itemTop = item.offsetTop;
    const itemBottom = itemTop + item.offsetHeight;
    if (itemTop < list.scrollTop) {
      list.scrollTop = itemTop;
    } else if (itemBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = itemBottom - list.clientHeight;
    }
  }, [outlineOpen, activeIndex, allNodes]);

  if (!visible) {
    return <div className={styles.minimap} style={{ width: MINIMAP_WIDTH }} aria-hidden="true" />;
  }

  const lastNodeTop = positionedNodes.length > 0
    ? positionedNodes[positionedNodes.length - 1].topRatio * minimapHeight
    : MINIMAP_RAIL_TOP;
  const railHeight = Math.max(1, lastNodeTop - MINIMAP_RAIL_TOP);
  const showOutline = outlineOpen && allNodes.length > 0;

  return (
    <div ref={containerRef} className={styles.minimap} data-minimap-root="">
      {showOutline ? (
        <aside
          id="chat-minimap-outline"
          className={styles.panel}
          data-minimap-outline-panel=""
          aria-label={t("chatMinimap.outline")}
        >
          <div className={styles.panelHeader}>
            <span className={styles.panelTitle}>{t("chatMinimap.outline")}</span>
            <span className={styles.panelCount}>
              {t("chatMinimap.turnCount", { count: turnsBefore + allNodes.length })}
            </span>
            <button
              type="button"
              className={styles.panelClose}
              onClick={() => setOutline(false)}
              title={t("chatMinimap.closeOutline")}
              aria-label={t("chatMinimap.closeOutline")}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div ref={outlineListRef} className={styles.panelList}>
            {turnsBefore > 0 && (
              <button
                type="button"
                className={styles.earlier}
                data-minimap-preview-earlier=""
                disabled={loadingEarlier || !onLoadEarlier}
                aria-busy={loadingEarlier || undefined}
                onClick={() => onLoadEarlier?.()}
              >
                {loadingEarlier
                  ? t("chatMinimap.loadingEarlier")
                  : t("chatMinimap.earlierTurns", { count: turnsBefore })}
              </button>
            )}
            {allNodes.map((node) => (
              <div
                key={node.index}
                ref={(element) => {
                  if (element) outlineItemRefs.current.set(node.index, element);
                  else outlineItemRefs.current.delete(node.index);
                }}
                className={styles.turn}
                data-minimap-preview-index={node.index}
                data-current={activeIndex === node.index ? "true" : undefined}
              >
                <span className={styles.number} aria-hidden="true">
                  {String(turnsBefore + node.index + 1).padStart(2, "0")}
                </span>
                <div className={styles.content}>
                  <button
                    type="button"
                    className={styles.user}
                    data-minimap-preview-user={node.index}
                    onClick={() => {
                      scrollToNode(node, "smooth");
                    }}
                  >
                    <span className={styles.userText}>
                      {getUserPreview(node.targetTurn.userMessage, t)}
                    </span>
                  </button>

                  {node.targetTurn.labels.map((label, labelIndex) => (
                    <div key={labelIndex} className={styles.entryLabel} data-turn-label="" title={t("chat.entryLabel", { label })}>
                      <EntryLabelIcon size={10} />
                      <span dir="auto">{label}</span>
                    </div>
                  ))}

                  {node.targetTurn.toolCount > 0 && (
                    <div
                      className={styles.toolMeta}
                      title={t("chatMinimap.toolCalls", { count: node.targetTurn.toolCount })}
                    >
                      {t("chatMinimap.toolCount", { count: node.targetTurn.toolCount })}
                    </div>
                  )}

                  {node.targetTurn.assistantPreviews.map((assistant, assistantIndex) => (
                    <div
                      key={assistantIndex}
                      className={styles.assistant}
                    >
                      <button
                        type="button"
                        className={styles.assistantJump}
                        data-minimap-preview-assistant={`${node.index}-${assistantIndex}`}
                        onClick={() => scrollToAssistant(node, assistantIndex)}
                        aria-label={t("chatMinimap.locateAssistant")}
                        title={t("chatMinimap.locateAssistant")}
                      >
                        A
                      </button>
                      <div className={styles.assistantBody}>
                        <AssistantOutline
                          markdown={assistant.markdown}
                          onAnswerClick={() => scrollToAssistant(node, assistantIndex)}
                          onHeadingClick={(headingIndex) => (
                            scrollToHeading(node, assistantIndex, headingIndex)
                          )}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </aside>
      ) : (
        <div
          className={styles.rail}
          onMouseDown={handleMouseDown}
          onMouseLeave={() => setHoveredIndex(null)}
          onMouseMove={(event) => {
            if (draggingRef.current) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
            const node = findNearestNode(ratio);
            const nextHovered = node?.index ?? null;
            setHoveredIndex((current) => (current === nextHovered ? current : nextHovered));
          }}
          style={{ width: MINIMAP_WIDTH }}
        >
        {turnsBefore > 0 && (
          <div
            data-minimap-earlier=""
            style={{
              position: "absolute",
              left: "50%",
              top: MINIMAP_RAIL_TOP - 10,
              height: 8,
              width: 1,
              background: "repeating-linear-gradient(to bottom, var(--text-dim) 0 2px, transparent 2px 4px)",
              transform: "translateX(-50%)",
              zIndex: 0,
            }}
          />
        )}
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: MINIMAP_RAIL_TOP,
            height: railHeight,
            width: 1,
            background: "var(--border)",
            transform: "translateX(-50%)",
            zIndex: 0,
          }}
        />

        {positionedNodes.map((node) => {
          const isHovered = hoveredIndex === node.index;
          const isActive = activeIndex === node.index;
          const labelled = node.targetTurn.labels.length > 0;

          return (
            <div
              key={node.index}
              data-minimap-node-index={node.index}
              data-minimap-node-active={isActive ? "" : undefined}
              data-minimap-node-labelled={labelled ? "" : undefined}
              style={{
                position: "absolute",
                top: `${node.topRatio * 100}%`,
                transform: "translateY(-50%)",
                left: 0,
                right: 0,
                height: Math.max(1, nodeGap),
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
                zIndex: 2,
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  background: labelled ? "var(--accent)" : isActive ? "var(--text-muted)" : "var(--bg)",
                  border: `1.5px solid ${labelled ? "var(--accent)" : isActive ? "var(--text-muted)" : "var(--text-dim)"}`,
                  boxShadow: isActive ? "0 0 0 2px var(--bg)" : "none",
                  transition: "transform 0.1s, background 0.1s, border-color 0.1s",
                  transform: isHovered ? "scale(1.3)" : isActive ? "scale(1.15)" : "scale(1)",
                }}
              />
            </div>
          );
        })}

        <button
          type="button"
          className={styles.outlineToggle}
          data-minimap-outline-toggle={outlineOpen ? "on" : "off"}
          aria-expanded={outlineOpen}
          aria-controls="chat-minimap-outline"
          title={t("chatMinimap.openOutline")}
          aria-label={t("chatMinimap.openOutline")}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            toggleOutline();
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6h11M9 12h11M9 18h11" />
            <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
            <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
            <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
          </svg>
        </button>
        </div>
      )}
    </div>
  );
});

// Hook to create a stable array of refs for messages
export function useMessageRefs(count: number): RefObject<(HTMLDivElement | null)[]> {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  refs.current = Array(count).fill(null).map((_, i) => refs.current[i] ?? null);
  return refs;
}
