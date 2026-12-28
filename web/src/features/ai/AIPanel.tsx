import type { ChatTool } from "../../shared/schema";
import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, MapPin, Maximize2, Minimize2, PanelRightClose, Send, Sparkles, SquarePen, X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/States";
import { cn } from "../../shared/cn";
import { useCurrentUser, userStorageKey } from "../../shared/auth";
import {
  appendConversationMessages,
  mergeConversationMessages,
  streamChat,
  useAIStatus,
  useConversationMessages,
  useConversations,
} from "./queries";
import type { AIPageContext } from "./queries";
export type { AIPageContext } from "./queries";
import type { ConversationMessage } from "./schema";

type Message = ConversationMessage & { active?: boolean };
type ChatInput = { message: string; context?: AIPageContext; model?: string };

export function AIPanel({
  open,
  mobile,
  fullscreen,
  width,
  minWidth,
  maxWidth,
  resizing,
  onClose,
  onToggleFullscreen,
  onResizeStart,
  onWidthStep,
  onWidthReset,
  onBusyChange,
  context,
}: {
  open: boolean;
  mobile: boolean;
  fullscreen: boolean;
  width: number;
  minWidth: number;
  maxWidth: number;
  resizing: boolean;
  onClose: () => void;
  onToggleFullscreen: () => void;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onWidthStep: (delta: number) => void;
  onWidthReset: () => void;
  onBusyChange?: (busy: boolean) => void;
  context?: AIPageContext;
}) {
  const user = useCurrentUser();
  const conversationKey = userStorageKey(user.id, "conversation-id");
  const [input, setInput] = useState("");
  const [attachContext, setAttachContext] = useState(true);
  const [selectedModel, setSelectedModel] = useState("");
  const [conversationId, setConversationId] = useState(() => localStorage.getItem(conversationKey) ?? "");
  const [messages, setMessages] = useState<Message[]>([]);
  const messageSequence = useRef(0);
  const chatAbort = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const queryClient = useQueryClient();
  const status = useAIStatus(open);
  const selectedModelRemoved = Boolean(selectedModel && status.data && !status.data.models.includes(selectedModel));
  const conversations = useConversations(open);

  useEffect(() => {
    if (conversationId) localStorage.setItem(conversationKey, conversationId);
  }, [conversationId, conversationKey]);

  const chat = useMutation({
    mutationFn: async ({ message, context: messageContext, model }: ChatInput) => {
      const controller = new AbortController();
      chatAbort.current?.abort();
      chatAbort.current = controller;
      await queryClient.cancelQueries({ queryKey: ["ai", "conversation", conversationId, "messages"] });
      controller.signal.throwIfAborted();
      let receivedDelta = false;
      let userMessageId = "";
      const tools: ChatTool[] = [];
      const response = await streamChat(
        conversationId,
        message,
        messageContext,
        model,
        (id, messageId, assistantMessageId) => {
          userMessageId = messageId;
          setConversationId(id);
          setMessages((current) =>
            current.map((item, index) => {
              if (index === current.length - 2) return { ...item, id: messageId };
              if (index === current.length - 1 && assistantMessageId) return { ...item, id: assistantMessageId };
              return item;
            }),
          );
        },
        (delta) => {
          setMessages((current) =>
            current.map((item, index) => {
              if (index !== current.length - 1 || item.role !== "assistant") return item;
              return { ...item, content: receivedDelta ? item.content + delta : delta };
            }),
          );
          receivedDelta = true;
        },
        (tool) => {
          const previous = tools.findIndex((item) => item.callId === tool.callId);
          if (previous >= 0) tools[previous] = tool;
          else tools.push(tool);
          setMessages((current) =>
            current.map((item, index) => {
              if (index !== current.length - 1 || item.role !== "assistant") return item;
              const nextTools = [...(item.tools ?? [])];
              const existing = nextTools.findIndex((candidate) => candidate.callId === tool.callId);
              if (existing >= 0) nextTools[existing] = tool;
              else nextTools.push(tool);
              return { ...item, tools: nextTools };
            }),
          );
          if (tool.status === "succeeded" && tool.risk !== "read_only") {
            const moduleId = tool.name.split(".", 1)[0];
            void Promise.all([
              queryClient.invalidateQueries({ queryKey: [moduleId] }),
              queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
              queryClient.invalidateQueries({ queryKey: ["notifications"] }),
            ]);
          }
        },
        controller.signal,
      );
      return { ...response, userMessageId, tools };
    },
    onSuccess: async (response, variables) => {
      setConversationId(response.conversationId);
      const queryKey = ["ai", "conversation", response.conversationId, "messages"];
      await queryClient.cancelQueries({ queryKey });
      appendConversationMessages(queryClient, response.conversationId, [
        { id: response.userMessageId, role: "user", content: variables.message },
        { id: response.messageId, role: "assistant", content: response.text, tools: response.tools },
      ]);
      setMessages((current) => current.slice(0, -2));
      void queryClient.invalidateQueries({ queryKey: ["ai", "conversations"] });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => {
      setMessages((current) =>
        current.map((item, index) => {
          if (index !== current.length - 1 || item.role !== "assistant") return { ...item, active: false };
          const prefix = item.content === "正在思考…" ? "" : `${item.content}\n\n`;
          const message = error.name === "AbortError" ? "回复已中断" : `请求失败：${error.message}`;
          return { ...item, active: false, content: `${prefix}${message}` };
        }),
      );
      void queryClient.invalidateQueries({ queryKey: ["ai", "conversation"] });
      void queryClient.invalidateQueries({ queryKey: ["ai", "conversations"] });
    },
  });

  const history = useConversationMessages(conversationId, open);
  const activeMessageIds = messages.filter((message) => message.active).map((message) => message.id);
  const visibleMessages = mergeConversationMessages(history.data ?? [], messages, activeMessageIds);
  const historyReady = !conversationId || history.data !== undefined;
  const aiOff = Boolean(status.data && !status.data.available);

  useEffect(() => {
    onBusyChange?.(chat.isPending);
  }, [chat.isPending, onBusyChange]);
  useEffect(() => {
    if (!open) return;
    const node = log.current;
    if (!node || !stickToBottom.current) return;
    node.scrollTo({ top: node.scrollHeight });
  }, [open, visibleMessages]);
  useEffect(() => {
    if (!open || mobile) return;
    const frame = requestAnimationFrame(() => {
      if (inputRef.current && !inputRef.current.disabled) {
        inputRef.current.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, mobile]);
  useEffect(() => () => chatAbort.current?.abort(), []);

  function handleSend() {
    const message = input.trim();
    if (!message || chat.isPending || !historyReady || !status.data?.available || selectedModelRemoved) return;
    const localId = `local-${++messageSequence.current}`;
    setMessages((current) => [
      ...current,
      { id: `${localId}-user`, role: "user", content: message, active: true },
      { id: `${localId}-assistant`, role: "assistant", content: "正在思考…", active: true },
    ]);
    setInput("");
    chat.mutate({ message, context: context && attachContext ? context : undefined, model: selectedModel || undefined });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function selectConversation(nextConversationId: string) {
    if (chat.isPending || nextConversationId === conversationId) return;
    setMessages([]);
    setSelectedModel("");
    setConversationId(nextConversationId);
    if (!nextConversationId) localStorage.removeItem(conversationKey);
  }

  const conversationOptions = [
    { value: "", label: "新对话" },
    ...(conversationId && !conversations.data?.some((item) => item.id === conversationId)
      ? [{ value: conversationId, label: "当前对话" }]
      : []),
    ...(conversations.data?.map((item) => ({ value: item.id, label: item.title })) ?? []),
  ];

  if (!open) return null;

  const headerControls = (
    <>
      <Select
        aria-label="选择对话"
        className="ai-header-conv"
        value={conversationId}
        options={conversationOptions}
        disabled={chat.isPending || conversations.isPending}
        onValueChange={selectConversation}
      />
      {conversations.hasNextPage && (
        <Button
          variant="ghost"
          size="sm"
          disabled={conversations.isFetching || chat.isPending}
          onClick={() => conversations.fetchNextPage()}
        >
          {conversations.isFetchingNextPage ? "…" : "更多"}
        </Button>
      )}
    </>
  );

  const newChatButton = (
    <Button
      variant="ghost"
      size="icon"
      aria-label="新建对话"
      title="新建对话"
      disabled={chat.isPending || (visibleMessages.length === 0 && !conversationId)}
      onClick={() => selectConversation("")}
    >
      <SquarePen size={15} />
    </Button>
  );

  const body = (
    <>
      <div
        ref={log}
        className="ai-log"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        onScroll={(event) => {
          const node = event.currentTarget;
          stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
      >
        <div className="ai-log-inner">
          {selectedModelRemoved && (
            <Notice
              tone="warning"
              title="所选模型已移除"
              action={
                <Button variant="secondary" size="sm" onClick={() => setSelectedModel("")} disabled={chat.isPending}>
                  使用默认模型
                </Button>
              }
            />
          )}
          {status.isError && (
            <Notice tone="danger" title="AI 状态加载失败">
              {status.error.message}
            </Notice>
          )}
          {conversations.isError && (
            <Notice
              tone="danger"
              title="对话列表加载失败"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => (conversations.isFetchNextPageError ? conversations.fetchNextPage() : conversations.refetch())}
                >
                  重试
                </Button>
              }
            />
          )}
          {status.data && !status.data.available && (
            <Notice
              title="AI 尚未启用"
              action={
                user.role === "admin" ? (
                  <ButtonLink variant="secondary" size="sm" to="/admin/settings?tab=ai" onClick={onClose}>
                    后台设置
                  </ButtonLink>
                ) : undefined
              }
            />
          )}
          {Boolean(conversationId) && !historyReady && history.isFetching && <Skeleton className="h-28" />}
          {history.isError && (
            <Notice
              tone="danger"
              title="对话记录加载失败"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())}
                >
                  重试
                </Button>
              }
            >
              {history.error.message}
            </Notice>
          )}
          {history.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={history.isFetching || chat.isPending}
                onClick={() => history.fetchNextPage()}
              >
                {history.isFetchingNextPage ? "加载中…" : "更早消息"}
              </Button>
            </div>
          )}
          {historyReady && visibleMessages.length === 0 && !aiOff && (
            <div className="flex flex-1 min-h-40 flex-col items-center justify-center gap-2 text-[var(--muted)]">
              <span className="icon-tile">
                <Sparkles size={18} />
              </span>
              <span className="text-[13px]">AI 助手</span>
            </div>
          )}
          {visibleMessages.map((message) => (
            <div key={message.id} className={cn("ai-message", message.role === "user" && "user")}>
              <div>{message.content}</div>
              {message.role === "assistant" &&
                message.tools?.map((tool) => (
                  <div key={tool.callId} className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-[var(--muted)]">
                    {tool.status === "succeeded" && <Check size={12} className="text-brand" aria-hidden="true" />}
                    <span>{tool.label}</span>
                    <span>{tool.status === "succeeded" ? "已完成" : "失败"}</span>
                    {tool.status === "failed" && tool.error && <span>{tool.error}</span>}
                  </div>
                ))}
            </div>
          ))}
        </div>
      </div>

      <form onSubmit={submit} className="ai-composer">
        <div className="ai-composer-inner">
          <div className="ai-composer-meta">
            <Select
              aria-label="选择模型"
              className="ai-model-select"
              value={selectedModel}
              onValueChange={setSelectedModel}
              disabled={chat.isPending || !status.data?.available}
              options={[
                { value: "", label: status.data?.defaultModel ? `${status.data.defaultModel}` : "默认模型" },
                ...(status.data?.models.map((id) => ({ value: id, label: id })) ?? []),
                ...(selectedModelRemoved ? [{ value: selectedModel, label: `${selectedModel}（已移除）` }] : []),
              ]}
            />
            {context && (
              <button
                type="button"
                className="ai-context-btn focus-ring ml-auto"
                aria-pressed={attachContext}
                title={attachContext ? `页面位置：${context.label}` : "附带页面位置"}
                onClick={() => setAttachContext((value) => !value)}
              >
                <MapPin size={12} aria-hidden="true" />
                <span className="truncate">{attachContext ? context.label : "页面位置"}</span>
              </button>
            )}
          </div>
          <div className="ai-composer-input-row">
            <textarea
              ref={inputRef}
              aria-label="发送给 Workbench AI 的消息"
              rows={2}
              disabled={!historyReady || aiOff}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  handleSend();
                }
              }}
              placeholder={aiOff ? "AI 尚未启用" : historyReady ? "输入消息…" : "加载中…"}
              className="ui-input min-h-10 flex-1 resize-none"
            />
            <Button
              size="icon"
              aria-label="发送消息"
              disabled={!input.trim() || chat.isPending || !historyReady || !status.data?.available || selectedModelRemoved}
            >
              <Send size={15} />
            </Button>
          </div>
        </div>
      </form>
    </>
  );

  if (mobile) {
    return (
      <Dialog.Root
        open={open}
        onOpenChange={(value) => {
          if (!value) onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ai-overlay" />
          <Dialog.Content className="ai-panel-mobile">
            <div className="ai-header">
              <Dialog.Title className="flex shrink-0 items-center gap-1.5 text-[14px] font-semibold text-[var(--heading)]">
                <Sparkles size={15} className="text-brand" aria-hidden="true" />
                <span className="sr-only">AI 助手</span>
              </Dialog.Title>
              <Dialog.Description className="sr-only">AI 对话</Dialog.Description>
              {headerControls}
              <div className="flex shrink-0 items-center gap-0.5">
                {newChatButton}
                <Dialog.Close asChild>
                  <Button variant="ghost" size="icon" aria-label="关闭 AI 面板">
                    <X size={16} />
                  </Button>
                </Dialog.Close>
              </div>
            </div>
            {body}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    <aside
      aria-label="AI 工作区"
      className={cn("ai-workspace", fullscreen && "is-fullscreen", resizing && "is-resizing")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          if (fullscreen) onToggleFullscreen();
          else onClose();
        }
      }}
    >
      {!fullscreen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整 AI 面板宽度"
          aria-valuenow={width}
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          tabIndex={0}
          title="拖动调整宽度，双击重置"
          className="ai-resizer focus-ring"
          onPointerDown={onResizeStart}
          onDoubleClick={onWidthReset}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              onWidthStep(24);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              onWidthStep(-24);
            } else if (event.key === "Home") {
              event.preventDefault();
              onWidthReset();
            }
          }}
        />
      )}
      <div className="ai-workspace-inner">
        <div className="ai-header">
          <span className="flex shrink-0 items-center text-brand" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          {headerControls}
          <div className="flex shrink-0 items-center gap-0.5">
            {newChatButton}
            <Button
              variant="ghost"
              size="icon"
              aria-label={fullscreen ? "退出全屏" : "全屏"}
              title={fullscreen ? "退出全屏" : "全屏"}
              onClick={onToggleFullscreen}
            >
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </Button>
            <Button variant="ghost" size="icon" aria-label="收起 AI 面板" title="收起" onClick={onClose}>
              <PanelRightClose size={15} />
            </Button>
          </div>
        </div>
        {body}
      </div>
    </aside>
  );
}
