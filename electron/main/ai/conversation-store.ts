import { newId } from '../../../database/ids';
import type { AiConversationRow, AiMessageRow } from '../../../database/repositories/ai-repository';

/** The slice of the AI repository the chat flow needs; SQLite-backed for normal windows, memory-only for private ones. */
export interface ConversationStore {
  createConversation(c: { workspaceId: string | null; providerKind: string | null; model: string | null; title: string; pageUrl: string | null }): AiConversationRow;
  getConversation(id: string): AiConversationRow | undefined;
  listConversations(limit: number): AiConversationRow[];
  updateConversation(id: string, patch: { title?: string; model?: string | null; providerKind?: string | null }): void;
  deleteConversation(id: string): void;
  addMessage(m: Omit<AiMessageRow, 'id' | 'seq' | 'createdAt'>): AiMessageRow;
  updateMessage(id: string, patch: { content?: string; status?: AiMessageRow['status']; errorCode?: string | null }): void;
  listMessages(conversationId: string): AiMessageRow[];
  deleteMessagesFrom(conversationId: string, seq: number): void;
  clearMessages(conversationId: string): void;
}

/** Private-window chats: kept in memory for the life of the window, never written to disk. */
export class MemoryConversationStore implements ConversationStore {
  private readonly convs = new Map<string, AiConversationRow>();
  private readonly msgs = new Map<string, AiMessageRow[]>();

  constructor(private readonly now: () => number = Date.now) {}

  createConversation(c: { workspaceId: string | null; providerKind: string | null; model: string | null; title: string; pageUrl: string | null }): AiConversationRow {
    const ts = this.now();
    const row: AiConversationRow = { id: newId(ts), ...c, createdAt: ts, updatedAt: ts };
    this.convs.set(row.id, row);
    this.msgs.set(row.id, []);
    return { ...row };
  }
  getConversation(id: string): AiConversationRow | undefined {
    const c = this.convs.get(id);
    return c ? { ...c } : undefined;
  }
  listConversations(limit: number): AiConversationRow[] {
    return [...this.convs.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map((c) => ({ ...c }));
  }
  updateConversation(id: string, patch: { title?: string; model?: string | null; providerKind?: string | null }): void {
    const c = this.convs.get(id);
    if (!c) return;
    if (patch.title !== undefined) c.title = patch.title;
    if (patch.model !== undefined) c.model = patch.model;
    if (patch.providerKind !== undefined) c.providerKind = patch.providerKind;
    c.updatedAt = this.now();
  }
  deleteConversation(id: string): void {
    this.convs.delete(id);
    this.msgs.delete(id);
  }
  addMessage(m: Omit<AiMessageRow, 'id' | 'seq' | 'createdAt'>): AiMessageRow {
    const list = this.msgs.get(m.conversationId);
    if (!list) throw new Error('Unknown conversation');
    const ts = this.now();
    const row: AiMessageRow = { ...m, id: newId(ts), seq: (list[list.length - 1]?.seq ?? 0) + 1, createdAt: ts };
    list.push(row);
    const c = this.convs.get(m.conversationId);
    if (c) c.updatedAt = ts;
    return { ...row };
  }
  updateMessage(id: string, patch: { content?: string; status?: AiMessageRow['status']; errorCode?: string | null }): void {
    for (const list of this.msgs.values()) {
      const m = list.find((x) => x.id === id);
      if (m) {
        if (patch.content !== undefined) m.content = patch.content;
        if (patch.status !== undefined) m.status = patch.status;
        if (patch.errorCode !== undefined) m.errorCode = patch.errorCode;
        return;
      }
    }
  }
  listMessages(conversationId: string): AiMessageRow[] {
    return (this.msgs.get(conversationId) ?? []).map((m) => ({ ...m }));
  }
  deleteMessagesFrom(conversationId: string, seq: number): void {
    const list = this.msgs.get(conversationId);
    if (list) this.msgs.set(conversationId, list.filter((m) => m.seq < seq));
  }
  clearMessages(conversationId: string): void {
    this.msgs.set(conversationId, []);
  }
}
