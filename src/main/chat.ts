import { ChatStore, MessageRow } from './db';
import { streamChat, ChatMessage } from './llm';
import { buildLlmMessages } from './system-prompt';

export interface ChatStreamHandlers {
  onDelta: (conversationId: number, delta: string) => void;
  /** Emitted for pipeline progress ("Searching job feeds…") to show in chat. */
  onStatus?: (conversationId: number, text: string) => void;
}

/**
 * Handle a chat send: persist the user message, stream the assistant reply,
 * persist the assistant message on completion. Returns the full reply.
 */
export async function handleChatSend(
  store: ChatStore,
  conversationId: number,
  userText: string,
  handlers: ChatStreamHandlers
): Promise<{ assistant: MessageRow; user: MessageRow }> {
  const user = store.appendMessage(conversationId, 'user', userText);
  store.maybeAutoTitle(conversationId, userText);

  const history = store.loadMessages(conversationId);
  // System prompt is prepended here (not persisted) so the model always knows
  // it has tools — see system-prompt.ts.
  const llmMessages: ChatMessage[] = buildLlmMessages(
    history.map((m) => ({ role: m.role, content: m.content }))
  );

  let assistantText = '';
  try {
    await streamChat(llmMessages, (delta) => {
      assistantText += delta;
      handlers.onDelta(conversationId, delta);
    });
  } catch (err) {
    // Mid-stream failure: whatever was already streamed to the user must be
    // persisted, otherwise a reload shows the question with no reply at all.
    if (assistantText.length > 0) {
      store.appendMessage(conversationId, 'assistant', assistantText);
    }
    throw err;
  }

  const assistant = store.appendMessage(conversationId, 'assistant', assistantText);
  return { assistant, user };
}
